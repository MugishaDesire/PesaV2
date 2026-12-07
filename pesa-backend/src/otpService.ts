import { randomUUID } from "node:crypto";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { AppError } from "./errors.js";
import type { Mailer, OtpPurpose } from "./mailer.js";
import { generateCode, hashCode, sameHash } from "./otp.js";

type OtpRow = { id: string; code_hash: string; expires_at: Date; attempts: number; created_at: Date };

async function latest(db: Db, userId: string, purpose: OtpPurpose): Promise<OtpRow | undefined> {
  const { rows } = await db.query<OtpRow>(
    `select id, code_hash, expires_at, attempts, created_at from otp_codes
     where user_id = $1 and purpose = $2 and consumed_at is null
     order by created_at desc limit 1`,
    [userId, purpose],
  );
  return rows[0];
}

// Make a new code, retire the old ones, and email it. Throws 429 if one was sent a moment ago.
export async function issueOtp(
  db: Db, cfg: Config, mailer: Mailer,
  user: { id: string; email: string }, purpose: OtpPurpose, now: Date,
): Promise<void> {
  const prev = await latest(db, user.id, purpose);
  if (prev) {
    const wait = new Date(prev.created_at).getTime() + cfg.otpResendMs - now.getTime();
    if (wait > 0) {
      throw new AppError(429, "Please wait before asking for another code", "otp_cooldown", {
        retryAfterSeconds: Math.ceil(wait / 1000),
      });
    }
  }
  const code = generateCode(cfg);
  await db.query("update otp_codes set consumed_at = $1 where user_id = $2 and purpose = $3 and consumed_at is null", [
    now, user.id, purpose,
  ]);
  await db.query(
    `insert into otp_codes (id, user_id, purpose, code_hash, expires_at, created_at) values ($1,$2,$3,$4,$5,$6)`,
    [randomUUID(), user.id, purpose, hashCode(cfg, user.id, purpose, code), new Date(now.getTime() + cfg.otpTtlMs), now],
  );
  await mailer.sendOtp(user.email, code, purpose);
}

// True only for the right code that is still valid. Every try counts; too many tries kill the code.
export async function checkOtp(
  db: Db, cfg: Config,
  userId: string, purpose: OtpPurpose, code: string, now: Date,
): Promise<void> {
  const bad = () => new AppError(400, "That code is wrong or has expired", "otp_invalid");
  const row = await latest(db, userId, purpose);
  if (!row || new Date(row.expires_at) <= now) throw bad();
  if (row.attempts >= cfg.otpMaxAttempts) {
    throw new AppError(429, "Too many wrong codes. Ask for a new code", "otp_locked");
  }
  await db.query("update otp_codes set attempts = attempts + 1 where id = $1", [row.id]);
  if (!sameHash(row.code_hash, hashCode(cfg, userId, purpose, code))) {
    // That was the last allowed try: say so now, so the user knows to ask for a new code instead of guessing again
    if (row.attempts + 1 >= cfg.otpMaxAttempts) throw new AppError(429, "Too many wrong codes. Ask for a new code", "otp_locked");
    throw bad();
  }
  await db.query("update otp_codes set consumed_at = $1 where id = $2", [now, row.id]);
}

// Used by "resend": only allowed when this person already started the flow recently
export async function hasRecentOtp(db: Db, userId: string, purpose: OtpPurpose, since: Date): Promise<boolean> {
  const { rows } = await db.query(
    "select 1 from otp_codes where user_id = $1 and purpose = $2 and created_at > $3 limit 1",
    [userId, purpose, since],
  );
  return rows.length > 0;
}
