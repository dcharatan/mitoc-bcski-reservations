import nodemailer from "nodemailer";
import type { Config } from "../config.ts";

export interface Email {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** One-click unsubscribe address for mail clients (RFC 8058). */
  unsubscribeUrl: string;
}

export interface Mailer {
  send(email: Email): void;
}

const RETRY_DELAYS_MS = [5_000, 60_000, 300_000];

/** Sends in the background: a slow mail server shouldn't hold up, or fail, the request that caused the email. */
export function createMailer(config: Pick<Config, "SMTP_URL" | "MAIL_FROM">): Mailer {
  if (!config.SMTP_URL) {
    return {
      send: ({ to, subject, text }) => console.log(`\n--- Email to ${to}: ${subject}\n${text}\n---\n`),
    };
  }
  const transport = nodemailer.createTransport(config.SMTP_URL);
  const attempt = async (email: Email, tries = 0): Promise<void> => {
    try {
      await transport.sendMail({
        from: config.MAIL_FROM,
        to: email.to,
        subject: email.subject,
        html: email.html,
        text: email.text,
        headers: {
          "List-Unsubscribe": `<${email.unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      });
    } catch (error) {
      const delay = RETRY_DELAYS_MS[tries];
      console.error(`Email "${email.subject}" failed (attempt ${tries + 1}):`, error);
      if (delay !== undefined) setTimeout(() => void attempt(email, tries + 1), delay).unref();
    }
  };
  return { send: (email) => void attempt(email) };
}
