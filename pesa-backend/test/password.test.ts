import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startTestApp } from "./helpers.js";

let t: Awaited<ReturnType<typeof startTestApp>>;
before(async () => { t = await startTestApp(); });
after(() => t.close());

const forgot = (email: string) => t.api("POST", "/auth/password/forgot", { email });
const reset = (email: string, code: string, newPassword: string) =>
  t.api("POST", "/auth/password/reset", { email, code, newPassword });
const lastCode = () => t.sent[t.sent.length - 1];

describe("forgot and reset password", () => {
  it("answers the same for an unknown email and sends nothing", async () => {
    const before = t.sent.length;
    const r = await forgot("nobody@example.com");
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(t.sent.length, before);
  });

  it("emails a reset code to a real account", async () => {
    const token = await t.newUser("ann@example.com"); // signed in on one device
    assert.equal((await t.api("GET", "/me", undefined, token)).status, 200);
    const r = await forgot("ann@example.com");
    assert.equal(r.status, 200);
    assert.equal(lastCode().purpose, "reset");
    assert.equal(lastCode().to, "ann@example.com");
  });

  it("a second request right away keeps the first code (cool-down) and still answers ok", async () => {
    const n = t.sent.length;
    assert.equal((await forgot("ann@example.com")).status, 200);
    assert.equal(t.sent.length, n);
  });

  it("refuses a wrong code and a weak password", async () => {
    assert.equal((await reset("ann@example.com", "000000", "newpassword1")).body.error.code, "otp_invalid");
    assert.equal((await reset("ann@example.com", lastCode().code, "short")).status, 400);
    assert.equal((await reset("nobody@example.com", "123456", "newpassword1")).body.error.code, "otp_invalid");
  });

  it("a login code cannot be used to reset a password", async () => {
    await t.api("POST", "/auth/login", { email: "ann@example.com", password: "secret123" });
    const loginCode = lastCode();
    assert.equal(loginCode.purpose, "login");
    assert.equal((await reset("ann@example.com", loginCode.code, "newpassword1")).body.error.code, "otp_invalid");
  });

  it("resets the password: old one stops working, new one works, old sessions end", async () => {
    t.advance(60 * 1000);
    await forgot("ann@example.com");
    const code = lastCode();
    assert.equal(code.purpose, "reset");
    const r = await reset("ann@example.com", code.code, "brandnew123");
    assert.equal(r.status, 200);
    // the code is single use
    assert.equal((await reset("ann@example.com", code.code, "another12345")).body.error.code, "otp_invalid");
    // old password no longer logs in, the new one does
    assert.equal((await t.api("POST", "/auth/login", { email: "ann@example.com", password: "secret123" })).status, 401);
    assert.equal((await t.api("POST", "/auth/login", { email: "ann@example.com", password: "brandnew123" })).status, 200);
  });

  it("signs out every session that existed before the reset", async () => {
    const { refreshToken } = await t.signInFull("ann@example.com", "brandnew123");
    t.advance(60 * 1000);
    await forgot("ann@example.com");
    assert.equal((await reset("ann@example.com", lastCode().code, "third-pass-99")).status, 200);
    const r = await t.api("POST", "/auth/refresh", { refreshToken });
    assert.equal(r.status, 401);
  });
});
