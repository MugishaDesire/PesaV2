import nodemailer from "nodemailer";
import type { Config } from "./config.js";

export type OtpPurpose = "login" | "reset"; // a code either signs you in or lets you choose a new password

export interface Mailer {
  sendOtp(to: string, code: string, purpose: OtpPurpose): Promise<void>;
}

// Development: print the code in the server console instead of sending an email
export const consoleMailer: Mailer = {
  async sendOtp(to, code, purpose) {
    printCode(to, code, purpose);
  },
};

// The 6-digit code, easy to spot in the backend terminal
function printCode(to: string, code: string, purpose: OtpPurpose) {
  const what = purpose === "reset" ? "PASSWORD RESET code" : "LOGIN code";
  console.log(`\n[OTP] ${what} for ${to}: ${code}\n`);
}

export function createMailer(cfg: Config): Mailer {
  if (!cfg.smtp) return consoleMailer;
  const transport = nodemailer.createTransport({
    host: cfg.smtp.host,
    port: cfg.smtp.port,
    secure: cfg.smtp.port === 465,
    auth: cfg.smtp.user ? { user: cfg.smtp.user, pass: cfg.smtp.pass } : undefined,
  });
  const minutes = Math.round(cfg.otpTtlMs / 60000);
  return {
    async sendOtp(to, code, purpose) {
      // While developing, also print the code in the terminal, so you never have to wait for the email
      const dev = cfg.nodeEnv !== "production";
      if (dev) printCode(to, code, purpose);
      try {
        await transport.sendMail({
        from: cfg.smtp!.from,
        to,
        subject: purpose === "reset" ? `Reset your Pesa password: ${code}` : `Your Pesa code: ${code}`,
        text:
          (purpose === "reset"
            ? `Use this code to choose a new Pesa password: ${code}`
            : `Use this code to sign in to Pesa: ${code}`) +
          `\n\nIt expires in ${minutes} minutes. If you did not ask for it, ignore this email (your password stays the same).`,
        });
      } catch (e) {
        if (!dev) throw e; // in production a failed email is a real error
        // While developing, the code above is enough: do not break the request because the email provider is not working
        console.warn(`[OTP] The email could not be sent (${(e as Error).message}). Use the code printed above.`);
      }
    },
  };
}