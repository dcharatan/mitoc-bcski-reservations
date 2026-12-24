import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Config } from "./config.ts";
import type { Connections } from "./connections.ts";
import { randomToken, sha256 } from "./crypto.ts";
import type { Db } from "./db.ts";
import { AppError, UpstreamError } from "./errors.ts";
import type { Emails } from "./mail/emails.ts";
import type { TripsClient } from "./upstream/trips.ts";
import type { User, Users } from "./users.ts";

const COOKIE = "session";
const LINK_MINUTES = 30;
const SESSION_DAYS = 60;
const MAX_LINKS_PER_HOUR = 5;

const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();
const DAY_MS = 86_400_000;

export class Auth {
  readonly #db: Db;
  readonly #users: Users;
  readonly #trips: TripsClient;
  readonly #emails: Emails;
  readonly #connections: Connections;
  readonly #config: Config;

  constructor(deps: {
    db: Db;
    users: Users;
    trips: TripsClient;
    emails: Emails;
    connections: Connections;
    config: Config;
  }) {
    this.#db = deps.db;
    this.#users = deps.users;
    this.#trips = deps.trips;
    this.#emails = deps.emails;
    this.#connections = deps.connections;
    this.#config = deps.config;
  }

  /**
   * Email a sign-in link to this address if it's the main one on a MITOC Trips account.
   * The caller must not reveal whether it was. If trips can't be asked, this fails for everybody, including the admins
   * who do get a link, so that the answer doesn't give away who they are.
   */
  async sendLink(email: string, next: string | null, siteUrl: string): Promise<void> {
    const { user, failure } = await this.#lookUp(email);
    if (user) this.#emailLink(user, email, next, siteUrl);
    if (failure instanceof UpstreamError) {
      console.warn(failure.message, failure.cause);
      throw new AppError(
        failure.status,
        failure.code,
        `${failure.needsToken ? "This site isn't connected to MITOC Trips" : "Couldn't reach MITOC Trips"}, so only admins can sign in right now. If this is an admin's address, a sign-in link is on its way.`,
      );
    }
    if (failure) throw failure;
  }

  #emailLink(user: User, email: string, next: string | null, siteUrl: string): void {
    const recent = this.#db
      .prepare<[number, string], number>("SELECT count(*) FROM login_tokens WHERE user_id = ? AND created_at > ?")
      .pluck()
      .get(user.id, fromNow(-3_600_000)) as number;
    if (recent >= MAX_LINKS_PER_HOUR) return;

    const token = randomToken();
    this.#db
      .prepare("INSERT INTO login_tokens (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(sha256(token), user.id, new Date().toISOString(), fromNow(LINK_MINUTES * 60_000));
    this.#emails.login({ id: user.id, email }, token, next, siteUrl);
  }

  /** Admins are found even if trips fails: they have to be able to get in to renew the token that this depends on. */
  async #lookUp(email: string): Promise<{ user: User | null; failure: unknown }> {
    let failure: unknown = null;
    try {
      const participant = await this.#trips.findByEmail(email);
      this.#connections.markWorking("trips");
      if (participant) return { user: this.#users.save(participant), failure };
    } catch (error) {
      this.#connections.noteFailure(error);
      failure = error;
    }
    return { user: this.#users.isAdminEmail(email) ? this.#users.byAdminEmail(email) : null, failure };
  }

  /** Match admins to their trips accounts. They may have signed in before that was possible. */
  async identifyAdmins(): Promise<void> {
    for (const email of this.#config.ADMIN_EMAILS) {
      await this.#lookUp(email);
    }
  }

  /**
   * Links keep working until they expire. Some mail systems (MIT's included) open links to scan them, which would use
   * up a link that only worked once.
   */
  signIn(token: string, c: Context): void {
    const userId = this.#db
      .prepare<[string, string], number>(
        "SELECT user_id FROM login_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
      )
      .pluck()
      .get(sha256(token), new Date().toISOString()) as number | undefined;
    if (userId === undefined) {
      throw new AppError(400, "bad_link", "This link has expired. Please ask for a new one.");
    }
    const session = randomToken();
    this.#db
      .prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .run(sha256(session), userId, fromNow(SESSION_DAYS * DAY_MS));
    setCookie(c, COOKIE, session, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure: this.#config.secureCookies,
      maxAge: SESSION_DAYS * 86_400,
    });
  }

  signOut(c: Context): void {
    const token = getCookie(c, COOKIE);
    if (token) {
      // Their sign-in links too, which may still be in this browser's history.
      this.#db
        .prepare(
          `UPDATE login_tokens SET used_at = ?
           WHERE used_at IS NULL AND user_id = (SELECT user_id FROM sessions WHERE token_hash = ?)`,
        )
        .run(new Date().toISOString(), sha256(token));
      this.#db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
    }
    deleteCookie(c, COOKIE, { path: "/" });
  }

  user(c: Context): User {
    const token = getCookie(c, COOKIE);
    const userId =
      token &&
      (this.#db
        .prepare<[string, string], number>("SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?")
        .pluck()
        .get(sha256(token), new Date().toISOString()) as number | undefined);
    const user = userId ? this.#users.byId(userId) : null;
    if (!user) throw new AppError(401, "signed_out", "Please sign in.");
    return user;
  }

  admin(c: Context): User {
    const user = this.user(c);
    if (!user.isAdmin) throw new AppError(403, "forbidden", "Only admins can do that.");
    return user;
  }

  purgeExpired(): void {
    const now = new Date().toISOString();
    this.#db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
    this.#db.prepare("DELETE FROM login_tokens WHERE expires_at < ?").run(fromNow(-DAY_MS));
  }
}
