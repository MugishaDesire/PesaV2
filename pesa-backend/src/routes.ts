import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { AppError } from "./errors.js";
import type { Mailer } from "./mailer.js";
import { checkOtp, hasRecentOtp, issueOtp } from "./otpService.js";
import { endSession, readResetTicket, resetTicketMatches, rotateSession, signResetTicket, startSession, verifyAccess } from "./tokens.js";

type User = { id: string; name: string; email: string; password_hash: string; email_verified: boolean; failed_logins: number; locked_until: Date | null };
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
const resetCodeBody = z.object({ email, code: z.string().regex(/^\d{6}$/) });
const resetBody = z.object({
  resetToken: z.string().min(20).max(1000),
  newPassword: z.string().min(8).max(72),
});
const refreshBody = z.object({ refreshToken: z.string().min(20).max(200) });

// A hash to compare against when the email is unknown, so "no such user" takes as long as "wrong password"
// Development only: say in the terminal why no code was printed (the app itself always gets the same answer)
const devLog = (cfg: Config, msg: string) => {
  if (cfg.nodeEnv !== "production") console.log(`[OTP] ${msg}`);
};

// The answer for a locked account: 429 with the time left, so the app can show "try again in 12 minutes"
function lockedError(until: Date, now: Date): AppError {
  const seconds = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
  const minutes = Math.ceil(seconds / 60);
  return new AppError(429, `Too many wrong passwords. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}, or reset your password.`, "account_locked", { retryAfterSeconds: seconds });
}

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
  // Three wrong passwords in a row lock the account for 15 minutes (LOGIN_MAX_FAILS / LOGIN_LOCK_MINUTES).
  r.post("/login", async (req, res) => {
    const b = loginBody.parse(req.body);
    const now = clock();
    const user = await findUser(b.email);

    // 1. Locked? Refuse before checking the password at all, so a guess cannot be tested during the lock
    if (user?.locked_until && user.locked_until > now) throw lockedError(user.locked_until, now);

    // 2. Check the password (an unknown email is compared with a dummy hash, so it takes the same time)
    const ok = await bcrypt.compare(b.password, user?.password_hash ?? DUMMY_HASH);

    if (!user || !ok) {
      if (!user) throw new AppError(401, "Wrong email or password", "bad_credentials");
      // 3. Wrong password: count it. One UPDATE does the counting and the locking, so two guesses sent at the same moment cannot both slip through.
      const lockUntil = new Date(now.getTime() + cfg.loginLockMs);
      const { rows } = await db.query<{ failed_logins: number; locked_until: Date | null }>(
        `update users set
           failed_logins = case when failed_logins + 1 >= $2 then 0 else failed_logins + 1 end,
           locked_until  = case when failed_logins + 1 >= $2 then $3::timestamptz else locked_until end
         where id = $1 returning failed_logins, locked_until`,
        [user.id, cfg.loginMaxFails, lockUntil],
      );
      const after = rows[0];
      if (after.failed_logins === 0) throw lockedError(lockUntil, now); // that was the last allowed try
      // Tries 1 and 2: the SAME answer as an unknown email, so nobody can use this to find out who has an account
      throw new AppError(401, "Wrong email or password", "bad_credentials");
    }

    // 4. Right password: forget earlier mistakes, then send the code
    if (user.failed_logins > 0 || user.locked_until) {
      await db.query("update users set failed_logins = 0, locked_until = null where id = $1", [user.id]);
    }
    await issueOtp(db, cfg, mailer, user, "login", now);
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

  // POST /auth/password/verify  { email, code }  ->  { resetToken }
  // Step 2 of 3 (forgot -> verify the code -> set the new password). Only checks the emailed code
  // (10 minutes, 3 tries, single use) and hands back a ticket that is good for 10 minutes and for ONE password change.
  r.post("/password/verify", async (req, res) => {
    const b = resetCodeBody.parse(req.body);
    const user = await findUser(b.email);
    if (!user) throw new AppError(400, "That code is wrong or has expired", "otp_invalid");
    const now = clock();
    await checkOtp(db, cfg, user.id, "reset", b.code, now);
    res.json({ resetToken: signResetTicket(cfg, user.id, user.password_hash, now) });
  });

  // POST /auth/password/reset  { resetToken, newPassword }  ->  sets the new password.
  // Step 3 of 3. The ticket proves the code was verified. Every device is signed out, and the user signs in again.
  r.post("/password/reset", async (req, res) => {
    const b = resetBody.parse(req.body);
    const now = clock();
    const ticket = readResetTicket(cfg, b.resetToken, now);
    const user = (await db.query<User>("select * from users where id = $1", [ticket.userId])).rows[0];
    // A ticket that was already used no longer matches the (changed) password, so it fails here
    if (!user || !resetTicketMatches(ticket, user.password_hash)) {
      throw new AppError(400, "This reset has expired. Ask for a new code", "reset_expired");
    }
    const hash = await bcrypt.hash(b.newPassword, 10);
    await db.query("update users set password_hash = $1, email_verified = true, failed_logins = 0, locked_until = null where id = $2", [hash, user.id]);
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
