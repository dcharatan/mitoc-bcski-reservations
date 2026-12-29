import {
  checkAffirmations,
  holdFor,
  REQUEST_STATUSES,
  TEXT_MAX,
  today as currentDay,
  type Affirmations,
  type ApiError,
  type AuthConfigDto,
  type GearListDto,
  type MeDto,
  type RequestInput,
} from "@bcski/shared";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { Auth, type SignedInUser } from "./auth.ts";
import type { Config } from "./config.ts";
import { Connections, SERVICES, testToken } from "./connections.ts";
import { verifySigned } from "./crypto.ts";
import type { Db } from "./db.ts";
import { AppError, RejectedError, UpstreamError } from "./errors.ts";
import { securityHeaders } from "./headers.ts";
import { Inventory } from "./inventory.ts";
import { Emails, type NotificationScope } from "./mail/emails.ts";
import type { Mailer } from "./mail/mailer.ts";
import { LIMITS, RateLimiter } from "./rateLimit.ts";
import { Requests } from "./requests.ts";
import { GeardbClient, type KnownApproval } from "./upstream/geardb.ts";
import { checkTurnstile } from "./turnstile.ts";
import { Users } from "./users.ts";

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
const affirmations = z.object({
  uphillOnly: z.boolean(),
  reportDamage: z.boolean(),
  noAvalancheTerrain: z.boolean(),
  returnBy: z.string().max(20).nullable(),
  ownRisk: z.boolean(),
});
const message = z.string().trim().max(TEXT_MAX);
const revision = z.number().int();

/** The form checks these too, but a request mustn't get through without them. */
function requireAffirmations(given: Affirmations, input: RequestInput): void {
  const problem = checkAffirmations(given, holdFor(input));
  if (problem) throw new AppError(422, "invalid", "Some answers need attention.", { affirmations: problem });
}
const idParam = z.object({ id: z.coerce.number().int().positive() });
const serviceParam = z.object({ service: z.enum(SERVICES) });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppError(400, "bad_request", z.prettifyError(result.error));
  return result.data;
}

/** The body of a request. Insisting on the JSON type keeps plain forms on other sites from sending anything. */
async function bodyOf(c: Context): Promise<unknown> {
  if (c.req.header("Content-Type")?.split(";")[0]!.trim().toLowerCase() === "application/json") {
    try {
      return await c.req.json();
    } catch {
      // Same answer as below.
    }
  }
  throw new AppError(400, "bad_request", "That request wasn't understood.");
}

const idOf = (c: Context) => parse(idParam, c.req.param()).id;

export interface AppOptions {
  config: Config;
  db: Db;
  mailer: Mailer;
  /** Who a request is from, as far as rate limits are concerned. */
  clientIp: (c: Context) => string;
  today?: () => string;
}

export interface App {
  /** Answers requests for /api/. */
  fetch: Hono["fetch"];
  /** Check the site tokens, retry leftover deletions and drop what has expired. To be run every half hour. */
  maintain: () => Promise<void>;
}

export function createApp({ config, db, mailer, clientIp, today = () => currentDay() }: AppOptions): App {
  const users = new Users(db, config.ADMIN_EMAILS);
  const connections = new Connections(db, config.APP_SECRET);
  const emails = new Emails(mailer, config.APP_URL, config.APP_SECRET);
  const geardb = new GeardbClient(config.GEARDB_URL, () => connections.token("geardb"));
  const ourApprovals = db.prepare<[string], KnownApproval>(
    `SELECT approval_id AS approvalId, geardb_person_id AS personId FROM requests JOIN users ON users.id = user_id
     WHERE status = 'approved' AND hold_end >= ? AND geardb_person_id IS NOT NULL`,
  );
  const inventory = new Inventory(geardb, {
    db,
    known: () => ourApprovals.all(today()),
    today,
    onError: (error) => connections.noteFailure(error),
  });
  const requests = new Requests({
    db,
    users,
    inventory,
    geardb,
    emails,
    appUrl: config.APP_URL,
    today,
  });
  const auth = new Auth({ db, users, geardb, emails, connections, config });
  connections.onLost = (service) => emails.connectionLost(users.adminsToNotify(), service);

  const limiter = new RateLimiter(db);
  const app = new Hono();

  app.onError((error, c) => {
    connections.noteFailure(error);
    if (error instanceof AppError) {
      if (error instanceof UpstreamError) console.warn(error.message, error.cause);
      if (error instanceof RejectedError) console.warn(error.detail);
      // Everything under /api/admin/ checks that it's talking to an admin before doing anything else.
      const forAdmin = error instanceof RejectedError && c.req.path.startsWith("/api/admin/");
      const body: ApiError = {
        error: error.code,
        message: forAdmin ? error.detail : error.message,
        ...(error.fields && { fields: error.fields }),
      };
      return c.json(body, error.status as ContentfulStatusCode);
    }
    console.error(error);
    return c.json<ApiError>({ error: "error", message: "Something went wrong on our side. Please try again." }, 500);
  });
  app.notFound((c) => c.json<ApiError>({ error: "not_found", message: "Not found." }, 404));

  const headers = Object.entries(securityHeaders(config));
  /** Every address of this site, by the origin that browsers send. */
  const ownUrls = new Map([config.APP_URL, ...config.OTHER_URLS].map((url) => [new URL(url).origin, url]));
  app.use(async (c, next) => {
    for (const [name, value] of headers) c.header(name, value);
    c.header("Cache-Control", "no-store");
    // Along with SameSite cookies and JSON-only bodies, this keeps other sites from acting on a user's behalf.
    const origin = c.req.header("Origin");
    if (c.req.method !== "GET" && origin && !ownUrls.has(origin)) {
      throw new AppError(403, "bad_origin", "That request came from another site.");
    }
    await next();
  });
  app.use(
    bodyLimit({
      maxSize: 100_000,
      onError: () => {
        throw new AppError(413, "too_large", "That's too much text.");
      },
    }),
  );

  // Signing in

  /** For addresses that work without signing in. */
  const strict = async (c: Context, next: () => Promise<void>) => {
    limiter.check(`${c.req.path} ${clientIp(c)}`, LIMITS.signedOut);
    await next();
  };

  app.get("/api/auth/config", (c) => c.json<AuthConfigDto>({ turnstileSiteKey: config.TURNSTILE_SITE_KEY || null }));

  app.post("/api/auth/link", strict, async (c) => {
    const { email, next, turnstile } = parse(
      z.object({
        email: z.email("Enter a valid email address."),
        next: z.string().max(200).nullish(),
        turnstile: z.string().max(2048).nullish(),
      }),
      await bodyOf(c),
    );
    if (config.TURNSTILE_SECRET_KEY) await checkTurnstile(config.TURNSTILE_SECRET_KEY, turnstile ?? null);
    const isLocalPath = next && /^\/(?![/\\])/.test(next);
    // Being signed in only counts for one address, so the link has to lead back to the one they're using.
    const siteUrl = ownUrls.get(c.req.header("Origin") ?? "") ?? config.APP_URL;
    await auth.sendLink(email.trim().toLowerCase(), isLocalPath ? next : null, siteUrl);
    return c.body(null, 204);
  });

  app.post("/api/auth/verify", strict, async (c) => {
    auth.signIn(parse(z.object({ token: z.string().max(200) }), await bodyOf(c)).token, c);
    return c.body(null, 204);
  });

  app.post("/api/auth/logout", async (c) => {
    auth.signOut(c);
    return c.body(null, 204);
  });

  // You

  const toMe = (user: SignedInUser): MeDto => ({
    email: user.email,
    name: user.name,
    isAdmin: user.isAdmin,
    settings: user.settings,
    savedProfile: user.savedProfile,
  });

  app.get("/api/me", (c) => c.json(toMe(auth.user(c))));

  app.patch("/api/me/settings", async (c) => {
    const user = auth.user(c);
    const body = parse(z.object({ notifyRequests: z.boolean(), notifyAdmin: z.boolean() }).partial(), await bodyOf(c));
    users.updateSettings(user.id, body);
    return c.json(toMe(auth.user(c)));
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

  app.post("/api/unsubscribe", strict, async (c) => {
    const { token, on } = parse(z.object({ token: z.string().max(500), on: z.boolean() }), await bodyOf(c));
    return c.json(setNotifications(token, on));
  });

  // Used by the "unsubscribe" buttons in mail clients themselves.
  app.post("/api/unsubscribe/one-click", strict, async (c) => {
    setNotifications(parse(z.object({ token: z.string().max(500) }), c.req.query()).token, false);
    return c.body(null, 204);
  });

  // Gear and requests

  app.get("/api/gear", async (c) => {
    const user = auth.user(c);
    const { snapshot, fetchedAt, stale } = await inventory.view();
    const mine = requests.approvalIdsOf(user);
    return c.json<GearListDto>({ items: snapshot.items(mine), broken: snapshot.broken(mine), fetchedAt, stale });
  });

  app.get("/api/gear/retired", async (c) => {
    auth.user(c);
    return c.json(await inventory.retired());
  });

  app.get("/api/requests", async (c) => c.json(await requests.listFor(auth.user(c))));

  app.post("/api/requests", async (c) => {
    const user = auth.user(c);
    const body = parse(z.object({ input: requestInput, saveProfile: z.boolean(), affirmations }), await bodyOf(c));
    requireAffirmations(body.affirmations, body.input);
    limiter.check(`submissions ${user.id}`, LIMITS.submissions);
    return c.json(await requests.create(user, body.input, body.saveProfile), 201);
  });

  app.put("/api/requests/:id", async (c) => {
    const user = auth.user(c);
    const body = parse(
      z.object({ input: requestInput, saveProfile: z.boolean(), reply: message, affirmations }),
      await bodyOf(c),
    );
    requireAffirmations(body.affirmations, body.input);
    limiter.check(`submissions ${user.id}`, LIMITS.submissions);
    return c.json(await requests.update(user, idOf(c), body.input, body.saveProfile, body.reply));
  });

  app.post("/api/requests/:id/cancel", async (c) => {
    const user = auth.user(c);
    limiter.check(`gear changes ${user.id}`, LIMITS.gearChanges);
    await requests.cancel(user, idOf(c));
    return c.body(null, 204);
  });

  app.post("/api/requests/:id/modify", async (c) => {
    const user = auth.user(c);
    const change = parse(z.object({ ski: gearId.nullable(), boots: gearId.nullable() }), await bodyOf(c));
    limiter.check(`gear changes ${user.id}`, LIMITS.gearChanges);
    await requests.modify(user, idOf(c), change);
    return c.body(null, 204);
  });

  // Admins

  app.get("/api/admin/requests", async (c) => {
    auth.admin(c);
    return c.json(await requests.listAll());
  });

  app.get("/api/admin/calendar", async (c) => {
    auth.admin(c);
    return c.json(await requests.calendar());
  });

  app.get("/api/admin/requests/:id/review", async (c) => {
    auth.admin(c);
    return c.json(await requests.review(idOf(c)));
  });

  app.post("/api/admin/requests/:id/approve", async (c) => {
    const admin = auth.admin(c);
    const body = parse(
      z.object({
        revision,
        ski: gearId.nullable(),
        boots: gearId.nullable(),
        message,
        withoutSkins: z.boolean(),
        personId: z.number().int().nullable(),
      }),
      await bodyOf(c),
    );
    await requests.approve(admin, idOf(c), body);
    return c.body(null, 204);
  });

  app.post("/api/admin/requests/:id/deny", async (c) => {
    const admin = auth.admin(c);
    const body = parse(z.object({ revision, message }), await bodyOf(c));
    await requests.deny(admin, idOf(c), body.revision, body.message);
    return c.body(null, 204);
  });

  app.post("/api/admin/requests/:id/delete", async (c) => {
    const admin = auth.admin(c);
    const body = parse(z.object({ revision, status: z.enum(REQUEST_STATUSES) }), await bodyOf(c));
    await requests.delete(admin, idOf(c), body.revision, body.status);
    return c.body(null, 204);
  });

  app.post("/api/admin/requests/:id/request-info", async (c) => {
    const admin = auth.admin(c);
    const body = parse(z.object({ revision, message: message.min(1, "Say what you need to know.") }), await bodyOf(c));
    await requests.requestInfo(admin, idOf(c), body.revision, body.message);
    return c.body(null, 204);
  });

  app.get("/api/admin/connections", async (c) => {
    auth.admin(c);
    return c.json(SERVICES.map((service) => connections.status(service)));
  });

  app.put("/api/admin/connections/:service", async (c) => {
    const admin = auth.admin(c);
    const { service } = parse(serviceParam, c.req.param());
    const { token: raw } = parse(z.object({ token: z.string().trim().min(1).max(500) }), await bodyOf(c));
    // Forgive pasting the whole "sessionid=…" pair.
    const token = raw.replace(/^sessionid=/, "").replace(/;$/, "");
    if (!/^[\w-]+$/.test(token)) throw new AppError(400, "bad_token", "That doesn't look like a sessionid value.");
    connections.save(service, token, await testToken(token, geardb), admin.email);
    inventory.clear();
    await auth.identifyAdmins();
    return c.json(connections.status(service));
  });

  app.delete("/api/admin/connections/:service", async (c) => {
    auth.admin(c);
    const { service } = parse(serviceParam, c.req.param());
    connections.remove(service);
    inventory.clear();
    return c.json(connections.status(service));
  });

  app.get("/api/admin/gear-report", async (c) => {
    auth.admin(c);
    return c.json(await inventory.report());
  });

  // Upkeep

  const maintain = async () => {
    auth.purgeExpired();
    limiter.purge();
    for (const service of SERVICES.filter((s) => connections.status(s).configured)) {
      try {
        await testToken(connections.token(service), geardb);
        connections.markWorking(service);
      } catch (error) {
        const expired = error instanceof AppError && error.code === "bad_token";
        connections.noteFailure(expired ? new UpstreamError(service, error.message, true) : error);
      }
    }
    if (!connections.status("geardb").ok) return;
    await requests.cleanUp();
    await auth.linkOldUsers();
  };

  return { fetch: app.fetch, maintain };
}
