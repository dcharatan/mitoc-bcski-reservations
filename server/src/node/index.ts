/** Runs the site on Node, for development or on an ordinary server. `worker/index.ts` is the one for Cloudflare. */
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { z } from "zod";
import { createApp } from "../app.ts";
import { loadConfig, parseSettings } from "../config.ts";
import { securityHeaders } from "../headers.ts";
import { consoleMailer } from "../mail/mailer.ts";
import { smtpMailer } from "./smtp.ts";
import { openDb } from "./sqlite.ts";

const WEB_ROOT = fileURLToPath(new URL("../../../web/dist", import.meta.url));
const MAINTENANCE_MS = 30 * 60_000;

const config = loadConfig(process.env);
const settings = parseSettings(
  z.object({
    PORT: z.coerce.number().default(3000),
    HOST: z.string().default("0.0.0.0"),
    DATABASE_PATH: z.string().default("data/app.db"),
    /** smtp://user:pass@host:587. Without it, emails are printed to the console (development only). */
    SMTP_URL: z.string().optional(),
    /** Set to 1 behind a reverse proxy, so that rate limits apply to visitors rather than to the proxy. */
    TRUST_PROXY: z.stringbool().default(false),
  }),
  process.env,
);
if (config.NODE_ENV === "production" && !settings.SMTP_URL) {
  throw new Error("Invalid configuration: SMTP_URL is required in production.");
}

const db = openDb(settings.DATABASE_PATH);
const app = createApp({
  config,
  db,
  mailer: settings.SMTP_URL ? smtpMailer(settings.SMTP_URL, config.MAIL_FROM) : consoleMailer,
  clientIp: (c) =>
    // The proxy adds the address it saw to the end. Anything before that could be made up.
    (settings.TRUST_PROXY && c.req.header("X-Forwarded-For")?.split(",").at(-1)?.trim()) ||
    (getConnInfo(c).remote.address ?? "unknown"),
});

const site = new Hono();
site.all("/api/*", (c) => app.fetch(c.req.raw, c.env));
site.use(async (c, next) => {
  for (const [name, value] of Object.entries(securityHeaders(config))) c.header(name, value);
  await next();
});
site.use(serveStatic({ root: WEB_ROOT }));
// The front end shows the right page for any other address.
site.get("*", serveStatic({ root: WEB_ROOT, path: "index.html" }));

const server = serve({ fetch: site.fetch, port: settings.PORT, hostname: settings.HOST }, () =>
  console.log(`Listening on port ${settings.PORT}; public address is ${config.APP_URL}`),
);

setInterval(() => void app.maintain().catch(console.error), MAINTENANCE_MS);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () =>
    server.close(() => {
      db.close();
      process.exit(0);
    }),
  );
}
