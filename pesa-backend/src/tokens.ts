import { createHash, randomBytes, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { AppError } from "./errors.js";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function signAccess(cfg: Config, userId: string): string {
  return jwt.sign({}, cfg.jwtSecret, { subject: userId, expiresIn: cfg.accessTtlSeconds, algorithm: "HS256" });
}

export function verifyAccess(cfg: Config, token: string): string {
  try {
    const p = jwt.verify(token, cfg.jwtSecret, { algorithms: ["HS256"] });
    if (typeof p === "string" || !p.sub) throw new Error("bad token");
    return p.sub;
  } catch {
    throw new AppError(401, "Please sign in again", "unauthorized");
  }
}

// ---- Reset ticket: given after the emailed code is verified, needed to set the new password ----
// Signed with OTP_SECRET (access tokens use JWT_SECRET), so a ticket can never be used as an access token or the other way round.
// "pv" is a fingerprint of the current password hash: once the password changes the ticket stops matching, so it works only once.
const RESET_TTL_SECONDS = 10 * 60;
const pwFingerprint = (passwordHash: string) => sha256(passwordHash).slice(0, 16);

// `now` comes from the app's clock (not the machine's), so tests can move time forward
export function signResetTicket(cfg: Config, userId: string, passwordHash: string, now: Date): string {
  return jwt.sign({ pv: pwFingerprint(passwordHash), iat: Math.floor(now.getTime() / 1000) }, cfg.otpSecret, {
    subject: userId, audience: "pwd-reset", expiresIn: RESET_TTL_SECONDS, algorithm: "HS256",
  });
}

// Returns the user id the ticket was issued for, and the fingerprint it carries
export function readResetTicket(cfg: Config, ticket: string, now: Date): { userId: string; pv: string } {
  try {
    const p = jwt.verify(ticket, cfg.otpSecret, { algorithms: ["HS256"], audience: "pwd-reset", clockTimestamp: Math.floor(now.getTime() / 1000) });
    if (typeof p === "string" || !p.sub || typeof p.pv !== "string") throw new Error("bad ticket");
    return { userId: p.sub, pv: p.pv };
  } catch {
    throw new AppError(400, "This reset has expired. Ask for a new code", "reset_expired");
  }
}

export const resetTicketMatches = (ticket: { pv: string }, passwordHash: string) => ticket.pv === pwFingerprint(passwordHash);

export type TokenPair = { accessToken: string; refreshToken: string; expiresIn: number };

export async function startSession(db: Db, cfg: Config, userId: string, now: Date): Promise<TokenPair> {
  const refreshToken = randomBytes(32).toString("base64url");
  await db.query(
    "insert into sessions (id, user_id, token_hash, expires_at, created_at) values ($1,$2,$3,$4,$5)",
    [randomUUID(), userId, sha256(refreshToken), new Date(now.getTime() + cfg.refreshTtlMs), now],
  );
  return { accessToken: signAccess(cfg, userId), refreshToken, expiresIn: cfg.accessTtlSeconds };
}

// Each refresh token works once. Using an old one again means it was stolen, so every session of that user is closed.
export async function rotateSession(db: Db, cfg: Config, refreshToken: string, now: Date): Promise<TokenPair> {
  const { rows } = await db.query<{ id: string; user_id: string; expires_at: Date; revoked_at: Date | null }>(
    "select id, user_id, expires_at, revoked_at from sessions where token_hash = $1",
    [sha256(refreshToken)],
  );
  const s = rows[0];
  if (!s) throw new AppError(401, "Please sign in again", "unauthorized");
  if (s.revoked_at) {
    await db.query("update sessions set revoked_at = $1 where user_id = $2 and revoked_at is null", [now, s.user_id]);
    throw new AppError(401, "Please sign in again", "unauthorized");
  }
  if (new Date(s.expires_at) <= now) throw new AppError(401, "Please sign in again", "unauthorized");
  await db.query("update sessions set revoked_at = $1 where id = $2", [now, s.id]);
  return startSession(db, cfg, s.user_id, now);
}

export async function endSession(db: Db, refreshToken: string, now: Date): Promise<void> {
  await db.query("update sessions set revoked_at = $1 where token_hash = $2 and revoked_at is null", [
    now,
    sha256(refreshToken),
  ]);
}
