/** Runs the site on Cloudflare. See wrangler.jsonc. */
import { DurableObject } from "cloudflare:workers";
import { createApp, type App } from "../app.ts";
import { loadConfig } from "../config.ts";
import { securityHeaders } from "../headers.ts";
import { consoleMailer } from "../mail/mailer.ts";
import { cloudflareMailer } from "./email.ts";
import { openDb } from "./sqlite.ts";

interface Env {
  BACK_END: DurableObjectNamespace<BackEnd>;
  ASSETS: Fetcher;
  EMAIL: SendEmail;
  NODE_ENV?: string;
  APP_URL: string;
  TURNSTILE_SITE_KEY?: string;
}

/**
 * The API and its database. There is only ever one of these, so that changes to the gear DB are made one at a time and
 * nothing gets double-booked.
 */
export class BackEnd extends DurableObject<Env> {
  readonly #app: App;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const config = loadConfig(env);
    this.#app = createApp({
      config,
      db: openDb(ctx.storage),
      mailer: config.NODE_ENV === "development" ? consoleMailer : cloudflareMailer(env.EMAIL, config.MAIL_FROM),
      clientIp: (c) => c.req.header("CF-Connecting-IP") ?? "unknown",
    });
  }

  override fetch(request: Request): Response | Promise<Response> {
    return this.#app.fetch(request);
  }

  maintain(): Promise<void> {
    return this.#app.maintain();
  }
}

/** Created near Boston, when it's first used. */
const backEnd = (env: Env) => env.BACK_END.getByName("main", { locationHint: "enam" });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol === "http:" && env.APP_URL.startsWith("https://")) {
      url.protocol = "https:";
      return Response.redirect(url.href, 308);
    }
    if (url.pathname.startsWith("/api/")) return backEnd(env).fetch(request);

    const page = await env.ASSETS.fetch(request);
    const response = new Response(page.body, page);
    for (const [name, value] of Object.entries(securityHeaders(env))) response.headers.set(name, value);
    return response;
  },

  async scheduled(_controller, env) {
    await backEnd(env).maintain();
  },
} satisfies ExportedHandler<Env>;
