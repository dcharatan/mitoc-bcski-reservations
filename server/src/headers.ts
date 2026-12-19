import type { Config } from "./config.ts";
import { TURNSTILE_ORIGIN } from "./turnstile.ts";

/** Sent with every page and every answer from the API. */
export function securityHeaders({
  APP_URL,
  TURNSTILE_SITE_KEY,
}: Pick<Config, "APP_URL" | "TURNSTILE_SITE_KEY">): Record<string, string> {
  const turnstile = TURNSTILE_SITE_KEY ? TURNSTILE_ORIGIN : "";
  return {
    "Content-Security-Policy": [
      "default-src 'self'",
      "img-src 'self' https: data:",
      "style-src 'self' 'unsafe-inline'",
      `script-src 'self' ${turnstile}`.trim(),
      `frame-src ${turnstile || "'none'"}`,
      "frame-ancestors 'none'",
      "form-action 'self'",
      "base-uri 'none'",
    ].join("; "),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    ...(APP_URL.startsWith("https://") && { "Strict-Transport-Security": "max-age=31536000" }),
  };
}
