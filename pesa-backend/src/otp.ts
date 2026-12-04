import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.js";

export function generateCode(cfg: Config): string {
  if (cfg.otpDevCode) return cfg.otpDevCode; // development only (config blocks it in production)
  return String(randomInt(0, 10 ** cfg.otpLength)).padStart(cfg.otpLength, "0");
}

// Codes are stored as a keyed hash, never as plain text
export function hashCode(cfg: Config, userId: string, purpose: string, code: string): string {
  return createHmac("sha256", cfg.otpSecret).update(`${userId}:${purpose}:${code}`).digest("hex");
}

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}
