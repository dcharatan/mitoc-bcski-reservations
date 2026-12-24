import { z } from "zod";

const url = z.url().transform((s) => s.replace(/\/+$/, ""));

const schema = z.object({
  NODE_ENV: z.string().default("production"),
  /** Public address of this site, used in emails. */
  APP_URL: url,
  /** Other addresses that the same site can be used at, comma-separated. */
  OTHER_URLS: z
    .string()
    .default("")
    .transform((s) =>
      s
        .split(",")
        .map((u) => u.trim())
        .filter(Boolean),
    )
    .pipe(z.array(url)),
  /** Encrypts the stored site tokens and signs unsubscribe links. */
  APP_SECRET: z.string().min(32, "APP_SECRET must be at least 32 characters"),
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
  /** Cloudflare Turnstile, which keeps bots from using the sign-in page to send email. Off without these. */
  TURNSTILE_SITE_KEY: z.string().optional(),
  TURNSTILE_SECRET_KEY: z.string().optional(),
  MAIL_FROM: z.string().default("MITOC Ski Reservations <noreply@localhost>"),
});

export type Config = z.infer<typeof schema> & { secureCookies: boolean };

/** Check settings against a schema, with an error message that says what to fix. */
export function parseSettings<T>(settings: z.ZodType<T>, env: object): T {
  const result = settings.safeParse(env);
  if (!result.success) throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  return result.data;
}

/** The settings that every way of running this has in common. */
export function loadConfig(env: object): Config {
  const config = parseSettings(schema, env);
  if (!config.TURNSTILE_SITE_KEY !== !config.TURNSTILE_SECRET_KEY) {
    throw new Error("Invalid configuration: set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY, or neither.");
  }
  const isHttps = (address: string) => address.startsWith("https://");
  if (config.OTHER_URLS.some((other) => isHttps(other) !== isHttps(config.APP_URL))) {
    throw new Error("Invalid configuration: APP_URL and OTHER_URLS must all be https, or all http.");
  }
  return { ...config, secureCookies: isHttps(config.APP_URL) };
}
