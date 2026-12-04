// Shared test setup: an app on an in-memory Postgres, a fake clock, and a mailer that keeps the codes.
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { newDb } from "pg-mem";
import { createApp } from "../src/app.js";
import type { Cache } from "../src/cache.js";
import { loadConfig } from "../src/config.js";
import type { Mailer } from "../src/mailer.js";

export async function startTestApp(env: Record<string, string> = {}, cache?: Cache) {
  const cfg = loadConfig({
    NODE_ENV: "test",
    JWT_SECRET: "j".repeat(40),
    OTP_SECRET: "o".repeat(40),
    RATE_LIMIT_MAX: "0",
    ...env,
  } as NodeJS.ProcessEnv);

  let now = new Date("2026-11-20T08:00:00Z");
  const sent: { to: string; code: string; purpose: string }[] = [];
  const mailer: Mailer = { async sendOtp(to, code, purpose) { sent.push({ to, code, purpose }); } };

  const { Pool } = newDb().adapters.createPg();
  const db = new Pool();
  await db.query(readFileSync(new URL("../src/schema.sql", import.meta.url), "utf8"));

  const server = createApp({ db, cfg, mailer, clock: () => now, cache }).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function api(method: string, path: string, body?: unknown, token?: string) {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  }
  const advance = (ms: number) => { now = new Date(now.getTime() + ms); };
  const setNow = (iso: string) => { now = new Date(iso); };

  // Create an account, sign in with the code, and return its access token
  async function newUser(email: string) {
    await api("POST", "/auth/signup", { name: "Test User", email, password: "secret123" });
    advance(60 * 1000);
    await api("POST", "/auth/login", { email, password: "secret123" });
    const v = await api("POST", "/auth/otp/verify", { email, code: sent[sent.length - 1].code });
    return v.body.accessToken as string;
  }

  // Sign in an account that already exists (used after the clock jumps, when the old token has expired)
  async function signInFull(email: string, password = "secret123") {
    advance(60 * 1000);
    await api("POST", "/auth/login", { email, password });
    const v = await api("POST", "/auth/otp/verify", { email, code: sent[sent.length - 1].code });
    return { accessToken: v.body.accessToken as string, refreshToken: v.body.refreshToken as string };
  }
  const signIn = async (email: string) => (await signInFull(email)).accessToken;

  return { api, sent, newUser, signIn, signInFull, advance, setNow, close: () => server.close() };
}
