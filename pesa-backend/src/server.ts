import "dotenv/config";
import pg from "pg";
import { createApp } from "./app.js";
import { memoryCache, redisCache } from "./cache.js";
import { loadConfig } from "./config.js";
import { createMailer } from "./mailer.js";

const cfg = loadConfig();
if (!cfg.databaseUrl) throw new Error("DATABASE_URL is missing");

const pool = new pg.Pool({
  connectionString: cfg.databaseUrl,
  ssl: cfg.nodeEnv === "production" ? { rejectUnauthorized: false } : undefined, // hosted Postgres (Supabase etc.)
});
const cache = cfg.redisUrl ? redisCache(cfg.redisUrl) : memoryCache();
const app = createApp({ db: pool, cfg, mailer: createMailer(cfg), cache });

app.listen(cfg.port, () => {
  console.log(`Cache: ${cfg.redisUrl ? "Redis" : "in-memory"}`);
  console.log(`Pesa API on http://localhost:${cfg.port}${cfg.otpDevCode ? `  (dev OTP code: ${cfg.otpDevCode})` : ""}`);
});
