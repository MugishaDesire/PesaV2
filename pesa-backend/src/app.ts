import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { ZodError } from "zod";
import { memoryCache, safe, type Cache } from "./cache.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { AppError } from "./errors.js";
import type { Mailer } from "./mailer.js";
import { budgetsRouter } from "./budgets.js";
import { expensesRouter } from "./expenses.js";
import { historyRouter } from "./history.js";
import { paymentsRouter } from "./payments.js";
import { plansRouter } from "./plans.js";
import { authRouter, meRouter } from "./routes.js";

export function createApp(deps: { db: Db; cfg: Config; mailer: Mailer; clock?: () => Date; cache?: Cache }) {
  const { db, cfg, mailer } = deps;
  const cache = safe(deps.cache ?? memoryCache()); // a cache problem never breaks a request
  const clock = deps.clock ?? (() => new Date());
  const app = express();

  app.set("trust proxy", 1); // behind one proxy (Render, Railway, Fly...) so rate limits see the real IP
  app.use(helmet());
  // Web pages may only call us from listed addresses (CORS_ORIGINS). In development, any localhost port is also allowed,
  // because Expo web can open on 8081, 8082, 19006... and a wrong port otherwise shows up as "could not reach the server".
  const localhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
  app.use(
    cors({
      origin: (origin, done) => {
        if (!origin) return done(null, true); // mobile apps and tools like Postman send no Origin
        const ok = cfg.corsOrigins.includes(origin) || (cfg.nodeEnv !== "production" && localhost.test(origin));
        done(null, ok);
      },
    }),
  );
  app.use(express.json({ limit: "10kb" }));

  app.get("/health", (_req, res) => res.json({ ok: true }));

  if (cfg.rateLimitMax > 0) {
    app.use("/auth", rateLimit({ windowMs: 15 * 60 * 1000, limit: cfg.rateLimitMax, standardHeaders: true, legacyHeaders: false }));
  }
  app.use("/auth", authRouter(db, cfg, mailer, clock));
  app.use("/me", meRouter(db, cfg));
  app.use("/plans", plansRouter(db, cfg, clock, cache));
  app.use("/budgets", budgetsRouter(db, cfg, clock, cache));
  app.use("/expenses", expensesRouter(db, cfg, clock, cache));
  app.use("/payments", paymentsRouter(db, cfg, clock, cache));
  app.use("/history", historyRouter(db, cfg, clock));

  app.use((_req, _res, next) => next(new AppError(404, "Not found", "not_found")));

  // One place that turns errors into JSON:  { error: { code, message, ... } }
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      return res.status(400).json({ error: { code: "invalid_input", message: "Check the details and try again", fields: err.issues.map((i) => ({ field: i.path.join("."), message: i.message })) } });
    }
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra } });
    }
    if ((err as { type?: string })?.type === "entity.parse.failed") {
      return res.status(400).json({ error: { code: "invalid_json", message: "Invalid JSON" } });
    }
    console.error(err);
    res.status(500).json({ error: { code: "server_error", message: "Something went wrong" } });
  });

  return app;
}
