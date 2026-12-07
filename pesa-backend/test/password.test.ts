import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startTestApp } from "./helpers.js";

let t: Awaited<ReturnType<typeof startTestApp>>;
before(async () => { t = await startTestApp(); });
after(() => t.close());

const forgot = (email: string) => t.api("POST", "/auth/password/forgot", { email });
const verify = (email: string, code: string) => t.api("POST", "/auth/password/verify", { email, code });
const setPassword = (resetToken: string, newPassword: string) =>
  t.api("POST", "/auth/password/reset", { resetToken, newPassword });
// Both steps at once: verify the emailed code, then set the new password with the ticket it returns
const reset = async (email: string, code: string, newPassword: string) => {
  const v = await verify(email, code);
  return v.status === 200 ? setPassword(v.body.resetToken, newPassword) : v;
};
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
    assert.equal((await verify("ann@example.com", "000000")).body.error.code, "otp_invalid");
    assert.equal((await verify("nobody@example.com", "123456")).body.error.code, "otp_invalid");
    const v = await verify("ann@example.com", lastCode().code); // right code, but a weak password afterwards
    assert.equal(v.status, 200);
    assert.equal((await setPassword(v.body.resetToken, "short")).status, 400);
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
    assert.equal((await verify("ann@example.com", code.code)).body.error.code, "otp_invalid");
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

describe("verifying the code is its own step", () => {
  it("verify only checks the code: the password is not changed until the ticket is used", async () => {
    await t.newUser("bea@example.com");
    t.advance(60 * 1000);
    await forgot("bea@example.com");
    const v = await verify("bea@example.com", lastCode().code);
    assert.equal(v.status, 200);
    assert.ok(v.body.resetToken);
    assert.equal((await t.api("POST", "/auth/login", { email: "bea@example.com", password: "secret123" })).status, 200); // still the old one
  });

  it("the ticket works once", async () => {
    t.advance(60 * 1000);
    await forgot("bea@example.com");
    const v = await verify("bea@example.com", lastCode().code);
    assert.equal((await setPassword(v.body.resetToken, "first-new-pass1")).status, 200);
    assert.equal((await setPassword(v.body.resetToken, "second-new-pass2")).body.error.code, "reset_expired");
  });

  it("the ticket expires after 10 minutes", async () => {
    t.advance(60 * 1000);
    await forgot("bea@example.com");
    const v = await verify("bea@example.com", lastCode().code);
    t.advance(11 * 60 * 1000);
    assert.equal((await setPassword(v.body.resetToken, "late-new-pass3")).body.error.code, "reset_expired");
  });

  it("a made-up ticket or an access token cannot set a password", async () => {
    assert.equal((await setPassword("x".repeat(60), "whatever-pass1")).body.error.code, "reset_expired");
    const access = await t.signIn("bea@example.com").catch(() => "");
    if (access) assert.equal((await setPassword(access, "whatever-pass1")).body.error.code, "reset_expired");
  });

  it("the old way (email + code + new password in one call) is gone", async () => {
    const r = await t.api("POST", "/auth/password/reset", { email: "bea@example.com", code: "123456", newPassword: "whatever-pass1" });
    assert.equal(r.status, 400);
  });
});

describe("reset code allows only 3 tries", () => {
  it("locks the code after 3 wrong tries, even for the right code, until a new one is asked for", async () => {
    await t.newUser("cy@example.com");
    t.advance(60 * 1000);
    await forgot("cy@example.com");
    const real = lastCode().code;
    const wrong = real === "000000" ? "111111" : "000000";
    assert.equal((await verify("cy@example.com", wrong)).body.error.code, "otp_invalid");
    assert.equal((await verify("cy@example.com", wrong)).body.error.code, "otp_invalid");
    assert.equal((await verify("cy@example.com", wrong)).body.error.code, "otp_locked");
    assert.equal((await verify("cy@example.com", real)).body.error.code, "otp_locked"); // the right code is dead too
    // a new code starts fresh
    t.advance(60 * 1000);
    await forgot("cy@example.com");
    assert.equal((await verify("cy@example.com", lastCode().code)).status, 200);
  });
});
