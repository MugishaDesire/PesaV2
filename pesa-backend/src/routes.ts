import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { AppError } from "./errors.js";
import type { Mailer } from "./mailer.js";
import { checkOtp, hasRecentOtp, issueOtp } from "./otpService.js";
import { endSession, rotateSession, startSession, verifyAccess } from "./tokens.js";

type User = { id: string; name: string; email: string; password_hash: string; email_verified: boolean };
const publicUser = (u: User) => ({ id: u.id, name: u.name, email: u.email });

const email = z.string().trim().toLowerCase().email().max(254);
const signupBody = z.object({
  name: z.string().trim().min(2).max(80),
  email,
  password: z.string().min(8).max(72), // bcrypt only reads the first 72 bytes
});
const loginBody = z.object({ email, password: z.string().min(1).max(72) });
const resendBody = z.object({ email });
const verifyBody = z.object({ email, code: z.string().regex(/^\d{6}$/) });
const resetBody = z.object({
  email,
  code: z.string().regex(/^\d{6}$/),
  newPassword: z.string().min(8).max(72),
});
const refreshBody = z.object({ refreshToken: z.string().min(20).max(200) });

// A hash to compare against when the email is unknown, so "no such user" takes as long as "wrong password"
// Development only: say in the terminal why no code was printed (the app itself always gets the same answer)
const devLog = (cfg: Config, msg: string) => {
  if (cfg.nodeEnv !== "production") console.log(`[OTP] ${msg}`);
};

const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

export function authRouter(db: Db, cfg: Config, mailer: Mailer, clock: () => Date): Router {
  const r = Router();
  const resendAfterSeconds = Math.round(cfg.otpResendMs / 1000);

  const findUser = async (mail: string) =>
    (await db.query<User>("select * from users where email = $1", [mail])).rows[0];

  // POST /auth/signup  { name, email, password }  ->  creates the account. No code and no sign-in here:
  // the user signs in next, and the sign-in code is what proves the email is theirs.
  r.post("/signup", async (req, res) => {
    const b = signupBody.parse(req.body);
    const now = clock();
    const hash = await bcrypt.hash(b.password, 10);
    const user = await findUser(b.email);
    if (user?.email_verified) throw new AppError(409, "An account with this email already exists. Sign in instead", "email_taken");
    if (user) {
      // Registered before but never signed in (so never proved the email): the newest details win.
      // This also stops someone from blocking an email address they do not own.
      await db.query("update users set name = $1, password_hash = $2 where id = $3", [b.name, hash, user.id]);
    } else {
      await db.query(
        "insert into users (id, name, email, password_hash, email_verified, created_at) values ($1,$2,$3,$4,false,$5)",
        [randomUUID(), b.name, b.email, hash, now],
      );
    }
    res.status(201).json({ created: true, email: b.email });
  });

  // POST /auth/login  { email, password }  ->  password is right, so send a code
  r.post("/login", async (req, res) => {
    const b = loginBody.parse(req.body);
    const user = await findUser(b.email);
    const ok = await bcrypt.compare(b.password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok) throw new AppError(401, "Wrong email or password", "bad_credentials");
    await issueOtp(db, cfg, mailer, user, "login", clock());
    res.json({ otpRequired: true, email: user.email, resendAfterSeconds });
  });

  // POST /auth/otp/request  { email }  ->  "Resend code". Always answers the same, so it reveals nothing.
  // Only works for someone who already started a login in the last 30 minutes.
  r.post("/otp/request", async (req, res) => {
    const b = resendBody.parse(req.body);
    const now = clock();
    const user = await findUser(b.email);
    if (user && (await hasRecentOtp(db, user.id, "login", new Date(now.getTime() - 30 * 60 * 1000)))) {
      try {
        await issueOtp(db, cfg, mailer, user, "login", now);
      } catch (e) {
        if (!(e instanceof AppError && e.code === "otp_cooldown")) throw e;
        devLog(cfg, `A login code for ${b.email} was sent less than ${resendAfterSeconds} seconds ago. Use that one (scroll up), or wait and ask again.`);
      }
    }
    res.json({ ok: true, resendAfterSeconds });
  });

  // POST /auth/password/forgot  { email }  ->  emails a 6-digit reset code.
  // Always answers the same, whether or not the email has an account, so it cannot be used to find out who has one.
  r.post("/password/forgot", async (req, res) => {
    const b = resendBody.parse(req.body);
    const user = await findUser(b.email);
    if (!user) devLog(cfg, `Password reset asked for ${b.email}, but there is no account with this email in this database. Nothing was sent.`);
    if (user) {
      try {
        await issueOtp(db, cfg, mailer, user, "reset", clock());
      } catch (e) {
        if (!(e instanceof AppError && e.code === "otp_cooldown")) throw e; // asked a moment ago: keep the first code
        devLog(cfg, `A reset code for ${b.email} was sent less than ${resendAfterSeconds} seconds ago. Use that one (scroll up), or wait and ask again.`);
      }
    }
    res.json({ ok: true, resendAfterSeconds });
  });

  // POST /auth/password/reset  { email, code, newPassword }  ->  sets the new password.
  // The code (10 minutes, 5 tries, single use) proves the email is theirs. Every device is signed out, and the user signs in again.
  r.post("/password/reset", async (req, res) => {
    const b = resetBody.parse(req.body);
    const now = clock();
    const user = await findUser(b.email);
    if (!user) throw new AppError(400, "That code is wrong or has expired", "otp_invalid");
    await checkOtp(db, cfg, user.id, "reset", b.code, now);
    const hash = await bcrypt.hash(b.newPassword, 10);
    await db.query("update users set password_hash = $1, email_verified = true where id = $2", [hash, user.id]);
    // If someone else had the old password, they lose their sessions too
    await db.query("update sessions set revoked_at = $1 where user_id = $2 and revoked_at is null", [now, user.id]);
    res.json({ ok: true });
  });

  // POST /auth/otp/verify  { email, code }  ->  tokens. The first successful code also confirms the email.
  r.post("/otp/verify", async (req, res) => {
    const b = verifyBody.parse(req.body);
    const now = clock();
    const user = await findUser(b.email);
    if (!user) throw new AppError(400, "That code is wrong or has expired", "otp_invalid");
    await checkOtp(db, cfg, user.id, "login", b.code, now);
    if (!user.email_verified) {
      await db.query("update users set email_verified = true where id = $1", [user.id]);
      user.email_verified = true;
    }
    res.json({ user: publicUser(user), ...(await startSession(db, cfg, user.id, now)) });
  });

  // POST /auth/refresh  { refreshToken }  ->  new tokens (the old refresh token stops working)
  r.post("/refresh", async (req, res) => {
    const b = refreshBody.parse(req.body);
    res.json(await rotateSession(db, cfg, b.refreshToken, clock()));
  });

  // POST /auth/logout  { refreshToken }
  r.post("/logout", async (req, res) => {
    const b = refreshBody.parse(req.body);
    await endSession(db, b.refreshToken, clock());
    res.json({ ok: true });
  });

  return r;
}

// Put in front of any route that needs a signed-in user: gives req.userId
export function requireAuth(cfg: Config) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    if (!m) throw new AppError(401, "Please sign in", "unauthorized");
    (req as Request & { userId: string }).userId = verifyAccess(cfg, m[1]);
    next();
  };
}

// Who is signed in (only after requireAuth ran)
export const userIdOf = (req: Request): string => (req as Request & { userId: string }).userId;

export function meRouter(db: Db, cfg: Config): Router {
  const r = Router();
  r.get("/", requireAuth(cfg), async (req, res) => {
    const id = (req as Request & { userId: string }).userId;
    const { rows } = await db.query<User>("select * from users where id = $1", [id]);
    if (!rows[0]) throw new AppError(401, "Please sign in", "unauthorized");
    res.json({ user: publicUser(rows[0]) });
  });
  return r;
}