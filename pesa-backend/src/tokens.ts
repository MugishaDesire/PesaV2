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
