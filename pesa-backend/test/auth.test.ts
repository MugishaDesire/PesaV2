import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { newDb } from "pg-mem";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { Mailer } from "../src/mailer.js";

const cfg = loadConfig({
  NODE_ENV: "test",
  JWT_SECRET: "j".repeat(40),
  OTP_SECRET: "o".repeat(40),
  RATE_LIMIT_MAX: "0",
} as NodeJS.ProcessEnv);

let now = new Date("2026-11-20T08:00:00Z");
const sent: { to: string; code: string; purpose: string }[] = [];
const mailer: Mailer = { async sendOtp(to, code, purpose) { sent.push({ to, code, purpose }); } };

let base = "";
let close = () => {};

async function api(path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const lastCode = () => sent[sent.length - 1].code;
const advance = (ms: number) => { now = new Date(now.getTime() + ms); };
const signup = (email = "ann@example.com", password = "secret123", name = "Ann Uwase") =>
  api("/auth/signup", { name, email, password });
// login + correct code = signed in
async function signIn(email = "ann@example.com", password = "secret123") {
  advance(60 * 1000); // stay clear of the resend cooldown
  const l = await api("/auth/login", { email, password });
  assert.equal(l.status, 200);
  return api("/auth/otp/verify", { email, code: lastCode() });
}

before(async () => {
  const mem = newDb();
  const { Pool } = mem.adapters.createPg();
  const db = new Pool();
  await db.query(readFileSync(new URL("../src/schema.sql", import.meta.url), "utf8"));
  const app = createApp({ db, cfg, mailer, clock: () => now });
  const server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => close());
beforeEach(() => { sent.length = 0; advance(5 * 60 * 1000); });

describe("signup", () => {
  it("creates the account without any code or sign-in", async () => {
    const s = await signup();
    assert.equal(s.status, 201);
    assert.equal(s.body.created, true);
    assert.equal(sent.length, 0); // no email, no code
    assert.equal(s.body.accessToken, undefined);
  });

  it("cannot reach /me or sign in without going through login + code", async () => {
    assert.equal((await api("/me")).status, 401);
  });

  it("validates input", async () => {
    const r = await api("/auth/signup", { name: "A", email: "nope", password: "short" });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, "invalid_input");
  });

  it("an account that never signed in can be registered again with new details", async () => {
    await signup("ed@example.com", "firstpass1", "Ed Old");
    const again = await signup("ed@example.com", "secondpass2", "Ed New");
    assert.equal(again.status, 201);
    advance(60 * 1000);
    const oldPw = await api("/auth/login", { email: "ed@example.com", password: "firstpass1" });
    assert.equal(oldPw.status, 401);
    const v = await signIn("ed@example.com", "secondpass2");
    assert.equal(v.body.user.name, "Ed New");
  });
});

describe("login + OTP", () => {
  it("wrong password and unknown email give the same answer and send nothing", async () => {
    const a = await api("/auth/login", { email: "ann@example.com", password: "wrongpass" });
    const b = await api("/auth/login", { email: "ghost@example.com", password: "whatever1" });
    assert.equal(a.status, 401);
    assert.deepEqual(a.body, b.body);
    assert.equal(sent.length, 0);
  });

  it("right password sends a code; the code gives tokens", async () => {
    const l = await api("/auth/login", { email: "Ann@Example.com", password: "secret123" });
    assert.equal(l.status, 200);
    assert.equal(l.body.otpRequired, true);
    assert.equal(sent.length, 1);
    const v = await api("/auth/otp/verify", { email: "ann@example.com", code: lastCode() });
    assert.equal(v.status, 200);
    assert.equal(v.body.user.email, "ann@example.com");
    assert.equal(v.body.user.password_hash, undefined);
    const me = await api("/me", undefined, v.body.accessToken);
    assert.equal(me.body.user.name, "Ann Uwase");
  });

  it("after the first sign-in the email counts as taken", async () => {
    const s = await signup();
    assert.equal(s.status, 409);
    assert.equal(s.body.error.code, "email_taken");
  });

  it("a code cannot be used twice", async () => {
    advance(60 * 1000);
    await api("/auth/login", { email: "ann@example.com", password: "secret123" });
    const code = lastCode();
    assert.equal((await api("/auth/otp/verify", { email: "ann@example.com", code })).status, 200);
    assert.equal((await api("/auth/otp/verify", { email: "ann@example.com", code })).status, 400);
  });

  it("a wrong code is refused and the code locks after 3 tries", async () => {
    advance(60 * 1000);
    await api("/auth/login", { email: "ann@example.com", password: "secret123" });
    const real = lastCode();
    const wrong = real === "000000" ? "111111" : "000000";
    for (let i = 0; i < 2; i++) {
      assert.equal((await api("/auth/otp/verify", { email: "ann@example.com", code: wrong })).status, 400);
    }
    // the third wrong try already says the code is locked
    assert.equal((await api("/auth/otp/verify", { email: "ann@example.com", code: wrong })).body.error.code, "otp_locked");
    const locked = await api("/auth/otp/verify", { email: "ann@example.com", code: real });
    assert.equal(locked.status, 429);
    assert.equal(locked.body.error.code, "otp_locked");
  });

  it("an expired code is refused", async () => {
    advance(60 * 1000);
    await api("/auth/login", { email: "ann@example.com", password: "secret123" });
    const code = lastCode();
    advance(11 * 60 * 1000);
    assert.equal((await api("/auth/otp/verify", { email: "ann@example.com", code })).status, 400);
  });

  it("a user who never signed in cannot skip the code", async () => {
    await signup("fay@example.com");
    const r = await api("/auth/otp/verify", { email: "fay@example.com", code: "123456" });
    assert.equal(r.status, 400);
  });
});

describe("resend", () => {
  it("is blocked inside the cooldown and works after it", async () => {
    advance(60 * 1000);
    await api("/auth/login", { email: "ann@example.com", password: "secret123" });
    const first = lastCode();
    sent.length = 0;
    await api("/auth/otp/request", { email: "ann@example.com" });
    assert.equal(sent.length, 0); // too soon
    advance(46 * 1000);
    const r = await api("/auth/otp/request", { email: "ann@example.com" });
    assert.equal(r.status, 200);
    assert.equal(sent.length, 1);
    if (first !== lastCode()) {
      assert.equal((await api("/auth/otp/verify", { email: "ann@example.com", code: first })).status, 400);
    }
  });

  it("sends nothing for strangers or when no login was started", async () => {
    advance(60 * 60 * 1000);
    sent.length = 0;
    const a = await api("/auth/otp/request", { email: "ghost@example.com" });
    const b = await api("/auth/otp/request", { email: "ann@example.com" });
    assert.equal(a.status, 200);
    assert.deepEqual(a.body, b.body);
    assert.equal(sent.length, 0);
  });
});

describe("sessions", () => {
  it("refresh rotates tokens, reuse closes everything, logout works", async () => {
    const v = await signIn();
    const r1 = v.body.refreshToken;
    const rot = await api("/auth/refresh", { refreshToken: r1 });
    assert.equal(rot.status, 200);
    const r2 = rot.body.refreshToken;
    assert.notEqual(r1, r2);
    assert.equal((await api("/auth/refresh", { refreshToken: r1 })).status, 401); // old one again
    assert.equal((await api("/auth/refresh", { refreshToken: r2 })).status, 401); // new one was closed too

    const v2 = await signIn();
    assert.equal((await api("/auth/logout", { refreshToken: v2.body.refreshToken })).status, 200);
    assert.equal((await api("/auth/refresh", { refreshToken: v2.body.refreshToken })).status, 401);
  });

  it("/me needs a valid token", async () => {
    assert.equal((await api("/me")).status, 401);
    assert.equal((await api("/me", undefined, "garbage")).status, 401);
  });
});

describe("CORS (web pages)", () => {
  it("allows any localhost port in development, but not other sites", async () => {
    const ask = (origin: string) =>
      fetch(base + "/health", { headers: { Origin: origin } }).then((r) => r.headers.get("access-control-allow-origin"));
    assert.equal(await ask("http://localhost:8082"), "http://localhost:8082");
    assert.equal(await ask("http://127.0.0.1:19006"), "http://127.0.0.1:19006");
    assert.equal(await ask("https://evil.example.com"), null);
  });
});
