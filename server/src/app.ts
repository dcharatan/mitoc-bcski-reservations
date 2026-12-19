import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import {
  TEXT_MAX,
  today as currentDay,
  type ApiError,
  type AuthConfigDto,
  type GearListDto,
  type MeDto,
} from "@bcski/shared";
import fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { Auth } from "./auth.ts";
import type { Config } from "./config.ts";
import { Connections, SERVICES, testToken } from "./connections.ts";
import { verifySigned } from "./crypto.ts";
import { openDb } from "./db.ts";
import { AppError, UpstreamError } from "./errors.ts";
import { Inventory } from "./inventory.ts";
import { Emails, type NotificationScope } from "./mail/emails.ts";
import { createMailer, type Mailer } from "./mail/mailer.ts";
import { Requests } from "./requests.ts";
import { GeardbClient, type KnownApproval } from "./upstream/geardb.ts";
import { checkTurnstile, TURNSTILE_ORIGIN } from "./turnstile.ts";
import { TripsClient } from "./upstream/trips.ts";
import { Users, type User } from "./users.ts";

const WEB_ROOT = fileURLToPath(new URL("../../web/dist", import.meta.url));
const MAINTENANCE_MS = 30 * 60_000;

// These only check shapes; validateRequest() in the shared package decides what makes sense.
const text = z.string().max(TEXT_MAX * 2);
const gearId = z.string().max(20);
const requestInput = z.object({
  forWhom: z.enum(["self", "other"]).nullable(),
  renterName: text,
  equipment: z.enum(["ski", "splitboard"]).nullable(),
  wantsSkis: z.boolean(),
  wantsBoots: z.boolean(),
  period: z.enum(["weekend", "range"]),
  weekend: text,
  startDate: text,
  endDate: text,
  destination: text,
  height: text,
  weight: text,
  gender: z.enum(["M", "F", "X"]).nullable(),
  bootSize: text,
  experience: text,
  bootPref: z.enum(["any", "ranked"]).nullable(),
  bootRanking: z.array(gearId).max(100),
  skiPref: z.enum(["any", "length", "ranked"]).nullable(),
  lengthMin: z.number().nullable(),
  lengthMax: z.number().nullable(),
  skiRanking: z.array(gearId).max(100),
});
const message = z.string().trim().max(TEXT_MAX);
const idParam = z.object({ id: z.coerce.number().int().positive() });
const serviceParam = z.object({ service: z.enum(["trips", "geardb"]) });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppError(400, "bad_request", z.prettifyError(result.error));
  return result.data;
}

export interface AppOptions {
  config: Config;
  mailer?: Mailer;
  today?: () => string;
}

export async function buildApp({
  config,
  mailer = createMailer(config),
  today = () => currentDay(),
}: AppOptions): Promise<FastifyInstance> {
  const db = openDb(config.DATABASE_PATH);
  const users = new Users(db, config.ADMIN_EMAILS);
  const connections = new Connections(db, config.APP_SECRET);
  const emails = new Emails(mailer, config.APP_URL, config.APP_SECRET);
  const trips = new TripsClient(config.TRIPS_URL, () => connections.token("trips"));
  const geardb = new GeardbClient(config.GEARDB_URL, () => connections.token("geardb"));
  const ourApprovals = db.prepare<[string], KnownApproval>(
    `SELECT approval_id AS approvalId, geardb_person_id AS personId FROM requests JOIN users ON users.id = user_id
     WHERE status = 'approved' AND hold_end >= ? AND geardb_person_id IS NOT NULL`,
  );
  const inventory = new Inventory(geardb, {
    known: () => ourApprovals.all(today()),
    today,
    onError: (error) => connections.noteFailure(error),
  });
  const requests = new Requests({
    db,
    users,
    inventory,
    trips,
    geardb,
    emails,
    appUrl: config.APP_URL,
    today,
  });
  const auth = new Auth({ db, users, trips, emails, connections, config });
  connections.onLost = (service) => emails.connectionLost(users.adminsToNotify(), service);

  const app = fastify({
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 100_000,
    logger: config.NODE_ENV === "test" ? false : { level: "warn" },
  });
  app.addHook("onClose", () => db.close());
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  app.setErrorHandler((error, request, reply) => {
    connections.noteFailure(error);
    if (error instanceof AppError) {
      if (error instanceof UpstreamError) request.log.warn({ detail: error.cause }, error.message);
      const body: ApiError = {
        error: error.code,
        message: error.message,
        ...(error.fields && { fields: error.fields }),
      };
      return reply.status(error.status).send(body);
    }
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) request.log.error(error);
    const body: ApiError = {
      error: "error",
      message:
        status === 429
          ? "Too many attempts. Please wait a few minutes."
          : status < 500
            ? "That request wasn't understood."
            : "Something went wrong on our side. Please try again.",
    };
    return reply.status(status).send(body);
  });

  const turnstileSource = config.TURNSTILE_SITE_KEY ? TURNSTILE_ORIGIN : "";
  const contentSecurityPolicy = [
    "default-src 'self'",
    "img-src 'self' https: data:",
    "style-src 'self' 'unsafe-inline'",
    `script-src 'self' ${turnstileSource}`.trim(),
    `frame-src ${turnstileSource || "'none'"}`,
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'none'",
  ].join("; ");
  app.addHook("onRequest", async (request, reply) => {
    void reply.headers({
      "Content-Security-Policy": contentSecurityPolicy,
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      ...(config.secureCookies && { "Strict-Transport-Security": "max-age=31536000" }),
    });
    // Along with SameSite cookies and JSON-only bodies, this keeps other sites from acting on a user's behalf.
    const { origin } = request.headers;
    if (request.method !== "GET" && origin && origin !== new URL(config.APP_URL).origin) {
      throw new AppError(403, "bad_origin", "That request came from another site.");
    }
  });

  // Signing in

  const strict = { config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } };

  app.get("/api/auth/config", (): AuthConfigDto => ({ turnstileSiteKey: config.TURNSTILE_SITE_KEY || null }));

  app.post("/api/auth/link", strict, async (request, reply) => {
    const { email, next, turnstile } = parse(
      z.object({
        email: z.email("Enter a valid email address."),
        next: z.string().max(200).nullish(),
        turnstile: z.string().max(2048).nullish(),
      }),
      request.body,
    );
    if (config.TURNSTILE_SECRET_KEY) await checkTurnstile(config.TURNSTILE_SECRET_KEY, turnstile ?? null);
    const isLocalPath = next && /^\/(?![/\\])/.test(next);
    await auth.sendLink(email.trim().toLowerCase(), isLocalPath ? next : null);
    return reply.status(204).send();
  });

  app.post("/api/auth/verify", strict, async (request, reply) => {
    auth.signIn(parse(z.object({ token: z.string().max(200) }), request.body).token, reply);
    return reply.status(204).send();
  });

  app.post("/api/auth/logout", async (request, reply) => {
    auth.signOut(request, reply);
    return reply.status(204).send();
  });

  // You

  const toMe = (user: User): MeDto => ({
    email: user.email,
    name: user.name,
    isAdmin: user.isAdmin,
    settings: user.settings,
    savedProfile: user.savedProfile,
  });

  app.get("/api/me", (request): MeDto => toMe(auth.user(request)));

  app.patch("/api/me/settings", (request): MeDto => {
    const user = auth.user(request);
    const body = parse(z.object({ notifyRequests: z.boolean(), notifyAdmin: z.boolean() }).partial(), request.body);
    users.updateSettings(user.id, body);
    return toMe(auth.user(request));
  });

  const setNotifications = (token: string, on: boolean): { email: string; scope: NotificationScope } => {
    const claim = z
      .object({ unsubscribe: z.enum(["requests", "admin"]), user: z.number() })
      .safeParse(verifySigned(config.APP_SECRET, token));
    const user = claim.success ? users.byId(claim.data.user) : null;
    if (!claim.success || !user) throw new AppError(400, "bad_link", "This link isn't valid.");
    const scope = claim.data.unsubscribe;
    users.updateSettings(user.id, scope === "admin" ? { notifyAdmin: on } : { notifyRequests: on });
    return { email: user.email, scope };
  };

  app.post("/api/unsubscribe", strict, (request) => {
    const { token, on } = parse(z.object({ token: z.string().max(500), on: z.boolean() }), request.body);
    return setNotifications(token, on);
  });

  // Used by the "unsubscribe" buttons in mail clients themselves.
  app.addContentTypeParser("application/x-www-form-urlencoded", (_request, payload, done) => {
    payload.resume();
    done(null, null);
  });
  app.post("/api/unsubscribe/one-click", strict, async (request, reply) => {
    setNotifications(parse(z.object({ token: z.string().max(500) }), request.query).token, false);
    return reply.status(204).send();
  });

  // Gear and requests

  app.get("/api/gear", async (request): Promise<GearListDto> => {
    const user = auth.user(request);
    const { snapshot, fetchedAt, stale } = await inventory.view();
    const mine = requests.approvalIdsOf(user);
    return { items: snapshot.items(mine), broken: snapshot.broken(mine), fetchedAt, stale };
  });

  app.get("/api/gear/retired", (request) => {
    auth.user(request);
    return inventory.retired();
  });

  app.get("/api/requests", (request) => requests.listFor(auth.user(request)));

  app.post("/api/requests", async (request, reply) => {
    const user = auth.user(request);
    const { input, saveProfile } = parse(z.object({ input: requestInput, saveProfile: z.boolean() }), request.body);
    return reply.status(201).send(await requests.create(user, input, saveProfile));
  });

  app.put("/api/requests/:id", (request) => {
    const user = auth.user(request);
    const body = parse(z.object({ input: requestInput, saveProfile: z.boolean(), reply: message }), request.body);
    return requests.update(user, parse(idParam, request.params).id, body.input, body.saveProfile, body.reply);
  });

  app.post("/api/requests/:id/cancel", async (request, reply) => {
    await requests.cancel(auth.user(request), parse(idParam, request.params).id);
    return reply.status(204).send();
  });

  app.post("/api/requests/:id/modify", async (request, reply) => {
    const user = auth.user(request);
    const change = parse(z.object({ ski: gearId.nullable(), boots: gearId.nullable() }), request.body);
    await requests.modify(user, parse(idParam, request.params).id, change);
    return reply.status(204).send();
  });

  // Admins

  app.get("/api/admin/requests", (request) => {
    auth.admin(request);
    return requests.listAll();
  });

  app.get("/api/admin/calendar", (request) => {
    auth.admin(request);
    return requests.calendar();
  });

  app.get("/api/admin/requests/:id/review", (request) => {
    auth.admin(request);
    return requests.review(parse(idParam, request.params).id);
  });

  app.post("/api/admin/requests/:id/approve", async (request, reply) => {
    const admin = auth.admin(request);
    const body = parse(
      z.object({
        ski: gearId.nullable(),
        boots: gearId.nullable(),
        message,
        withoutSkins: z.boolean(),
        personId: z.number().int().nullable(),
      }),
      request.body,
    );
    await requests.approve(admin, parse(idParam, request.params).id, body);
    return reply.status(204).send();
  });

  app.post("/api/admin/requests/:id/deny", async (request, reply) => {
    const admin = auth.admin(request);
    await requests.deny(admin, parse(idParam, request.params).id, parse(z.object({ message }), request.body).message);
    return reply.status(204).send();
  });

  app.post("/api/admin/requests/:id/request-info", async (request, reply) => {
    const admin = auth.admin(request);
    const body = parse(z.object({ message: message.min(1, "Say what you need to know.") }), request.body);
    await requests.requestInfo(admin, parse(idParam, request.params).id, body.message);
    return reply.status(204).send();
  });

  app.get("/api/admin/connections", (request) => {
    auth.admin(request);
    return SERVICES.map((service) => connections.status(service));
  });

  app.put("/api/admin/connections/:service", async (request) => {
    const admin = auth.admin(request);
    const { service } = parse(serviceParam, request.params);
    const { token: raw } = parse(z.object({ token: z.string().trim().min(1).max(500) }), request.body);
    // Forgive pasting the whole "sessionid=…" pair.
    const token = raw.replace(/^sessionid=/, "").replace(/;$/, "");
    if (!/^[\w-]+$/.test(token)) throw new AppError(400, "bad_token", "That doesn't look like a sessionid value.");
    connections.save(service, token, await testToken(service, token, { trips, geardb }), admin.email);
    if (service === "geardb") inventory.clear();
    if (service === "trips") await auth.identifyAdmins();
    return connections.status(service);
  });

  app.delete("/api/admin/connections/:service", (request) => {
    auth.admin(request);
    const { service } = parse(serviceParam, request.params);
    connections.remove(service);
    inventory.clear();
    return connections.status(service);
  });

  app.get("/api/admin/gear-report", (request) => {
    auth.admin(request);
    return inventory.report();
  });

  // Front end

  if (existsSync(WEB_ROOT)) {
    await app.register(fastifyStatic, { root: WEB_ROOT });
  }
  app.setNotFoundHandler((request, reply) => {
    if (request.method === "GET" && !request.url.startsWith("/api/") && existsSync(WEB_ROOT)) {
      return reply.sendFile("index.html");
    }
    return reply.status(404).send({ error: "not_found", message: "Not found." } satisfies ApiError);
  });

  // Upkeep

  const maintain = async () => {
    auth.purgeExpired();
    for (const service of SERVICES.filter((s) => connections.status(s).configured)) {
      try {
        await testToken(service, connections.token(service), { trips, geardb });
        connections.markWorking(service);
      } catch (error) {
        const expired = error instanceof AppError && error.code === "bad_token";
        connections.noteFailure(expired ? new UpstreamError(service, error.message, true) : error);
      }
    }
    if (connections.status("geardb").ok) await requests.cleanUp();
  };
  app.decorate("maintain", maintain);
  if (config.NODE_ENV !== "test") {
    const timer = setInterval(() => void maintain().catch((e) => app.log.error(e)), MAINTENANCE_MS);
    timer.unref();
    app.addHook("onClose", () => clearInterval(timer));
  }

  return app;
}

declare module "fastify" {
  interface FastifyInstance {
    /** Check the site tokens, retry leftover deletions and drop expired sessions. Runs every half hour. */
    maintain: () => Promise<void>;
  }
}
