export type Config = {
  nodeEnv: string;
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  otpSecret: string;
  otpDevCode: string | null; // development only
  otpLength: number;
  otpTtlMs: number;
  otpMaxAttempts: number;
  otpResendMs: number; // minimum gap between two codes for the same user
  loginMaxFails: number; // wrong passwords in a row before the account is locked
  loginLockMs: number; // how long the lock lasts
  accessTtlSeconds: number;
  refreshTtlMs: number;
  corsOrigins: string[];
  timezone: string; // which clock decides what "this month" is
  fakePayments: boolean; // lets the app mark savings as paid by itself (development only, until MoMo checks exist)
  rateLimitMax: number; // requests per 15 min per IP on /auth (0 = off, for tests)
  paymentCheckRecipient: boolean; // the pasted SMS must show the number that was paid (PAYMENT_CHECK_RECIPIENT=false to relax)
  redisUrl: string | null; // set REDIS_URL to share the cache between servers; empty = in-memory cache
  smtp: { host: string; port: number; user: string; pass: string; from: string } | null;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const nodeEnv = env.NODE_ENV ?? "development";
  const need = (name: string): string => {
    const v = env[name];
    if (!v || v.length < 16) throw new Error(`${name} is missing or too short (use 32+ random characters)`);
    return v;
  };
  const isProd = nodeEnv === "production";
  const devCode = env.OTP_DEV_CODE && !isProd ? env.OTP_DEV_CODE : null;
  if (devCode && !/^\d{6}$/.test(devCode)) throw new Error("OTP_DEV_CODE must be 6 digits");

  return {
    nodeEnv,
    port: Number(env.PORT ?? 4000),
    databaseUrl: env.DATABASE_URL ?? "",
    jwtSecret: need("JWT_SECRET"),
    otpSecret: need("OTP_SECRET"),
    otpDevCode: devCode,
    otpLength: 6,
    otpTtlMs: 10 * 60 * 1000,
    otpMaxAttempts: Number(env.OTP_MAX_ATTEMPTS ?? 3), // wrong tries per code (login and reset), then the code is dead
    otpResendMs: 45 * 1000, // same as the 45 s countdown in the app
    loginMaxFails: Number(env.LOGIN_MAX_FAILS ?? 3),
    loginLockMs: Number(env.LOGIN_LOCK_MINUTES ?? 15) * 60 * 1000,
    accessTtlSeconds: 15 * 60,
    refreshTtlMs: 30 * 24 * 60 * 60 * 1000,
    corsOrigins: (env.CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    timezone: env.APP_TIMEZONE ?? "Africa/Kigali",
    fakePayments: env.ALLOW_FAKE_PAYMENTS ? env.ALLOW_FAKE_PAYMENTS === "true" : !isProd,
    rateLimitMax: Number(env.RATE_LIMIT_MAX ?? 30),
    paymentCheckRecipient: env.PAYMENT_CHECK_RECIPIENT !== "false",
    redisUrl: env.REDIS_URL?.trim() || null,
    smtp: env.SMTP_HOST
      ? {
          host: env.SMTP_HOST,
          port: Number(env.SMTP_PORT ?? 587),
          user: env.SMTP_USER ?? "",
          pass: env.SMTP_PASS ?? "",
          from: env.MAIL_FROM ?? "Pesa <no-reply@pesa.example>",
        }
      : null,
  };
}
