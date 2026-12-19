import { z } from "zod";

const url = z.url().transform((s) => s.replace(/\/+$/, ""));

const schema = z.object({
  NODE_ENV: z.string().default("production"),
  PORT: z.coerce.number().default(3000),
  HOST: z.string().default("0.0.0.0"),
  /** Public address of this site, used in emails. */
  APP_URL: url,
  /** Encrypts the stored site tokens and signs unsubscribe links. */
  APP_SECRET: z.string().min(32, "APP_SECRET must be at least 32 characters"),
  DATABASE_PATH: z.string().default("data/app.db"),
  ADMIN_EMAILS: z
    .string()
    .transform((s) =>
      s
        .split(",")
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    )
    .pipe(z.array(z.email()).min(1)),
  TRIPS_URL: url.default("https://mitoc-trips.mit.edu"),
  GEARDB_URL: url.default("https://mitoc-gear.mit.edu"),
  /** smtp://user:pass@host:587. Without it, emails are printed to the console (development only). */
  SMTP_URL: z.string().optional(),
  /** Set to 1 behind a reverse proxy, so that rate limits apply to visitors rather than to the proxy. */
  TRUST_PROXY: z.stringbool().default(false),
  /** Cloudflare Turnstile, which keeps bots from using the sign-in page to send email. Off without these. */
  TURNSTILE_SITE_KEY: z.string().optional(),
  TURNSTILE_SECRET_KEY: z.string().optional(),
  MAIL_FROM: z.string().default("MITOC Ski Reservations <noreply@localhost>"),
});

export type Config = z.infer<typeof schema> & { secureCookies: boolean };

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  const config = result.data;
  if (config.NODE_ENV === "production" && !config.SMTP_URL) {
    throw new Error("Invalid configuration: SMTP_URL is required in production.");
  }
  if (!config.TURNSTILE_SITE_KEY !== !config.TURNSTILE_SECRET_KEY) {
    throw new Error("Invalid configuration: set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY, or neither.");
  }
  return { ...config, secureCookies: config.APP_URL.startsWith("https://") };
}
