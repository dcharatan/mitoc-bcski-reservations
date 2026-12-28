import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Config } from "./config.ts";
import type { Connections } from "./connections.ts";
import { randomToken, sha256 } from "./crypto.ts";
import type { Db } from "./db.ts";
import { AppError, UpstreamError } from "./errors.ts";
import type { Emails } from "./mail/emails.ts";
import type { GeardbClient } from "./upstream/geardb.ts";
import type { User, Users } from "./users.ts";

const COOKIE = "session";
const LINK_MINUTES = 30;
const SESSION_DAYS = 60;
const MAX_LINKS_PER_HOUR = 5;

const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();
const DAY_MS = 86_400_000;

/** `isAdmin` depends on how they signed in: it takes a link that was sent to an address in ADMIN_EMAILS. */
export interface SignedInUser extends User {
  isAdmin: boolean;
}

export class Auth {
  readonly #db: Db;
  readonly #users: Users;
  readonly #geardb: GeardbClient;
  readonly #emails: Emails;
  readonly #connections: Connections;
  readonly #config: Config;

  constructor(deps: {
    db: Db;
    users: Users;
    geardb: GeardbClient;
    emails: Emails;
    connections: Connections;
    config: Config;
  }) {
    this.#db = deps.db;
    this.#users = deps.users;
    this.#geardb = deps.geardb;
    this.#emails = deps.emails;
    this.#connections = deps.connections;
    this.#config = deps.config;
  }

  /**
   * Email a sign-in link to this address if it's the main one on a gear DB record.
   * The caller must not reveal whether it was. If the gear DB can't be asked, this fails for everybody, including the admins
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
        `${failure.needsToken ? "This site isn't connected to the gear database" : "Couldn't reach the gear database"}, so only admins can sign in right now. If this is an admin's address, a sign-in link is on its way.`,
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
      .prepare("INSERT INTO login_tokens (token_hash, user_id, email, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .run(sha256(token), user.id, email, new Date().toISOString(), fromNow(LINK_MINUTES * 60_000));
    this.#emails.login({ id: user.id, email }, token, next, siteUrl);
  }

  /** Admins are found even if this fails: they have to be able to get in to renew the token that it depends on. */
  async #lookUp(email: string): Promise<{ user: User | null; failure: unknown }> {
    let failure: unknown = null;
    try {
      const person = await this.#geardb.personByMainEmail(email);
      this.#connections.markWorking("geardb");
      if (person) return { user: this.#users.save({ ...person, email }), failure };
    } catch (error) {
      this.#connections.noteFailure(error);
      failure = error;
    }
    return { user: this.#users.isAdminEmail(email) ? this.#users.byAdminEmail(email) : null, failure };
  }

  /** Match admins to their gear DB records. They may have signed in before that was possible. */
  async identifyAdmins(): Promise<void> {
    for (const email of this.#config.ADMIN_EMAILS) await this.#lookUp(email);
  }

  /**
   * Find the gear DB records of people who made requests when MITOC Trips was used to sign in. Their address there may
   * be an alternate one here, so they wouldn't be recognized by signing in.
   */
  async linkOldUsers(): Promise<void> {
    for (const user of this.#users.unlinkedWithRequests()) {
      try {
        const matches = await this.#geardb.peopleWithEmail(user.email);
        if (matches.length === 1) this.#users.adopt(user.id, matches[0]!.id);
      } catch (error) {
        this.#connections.noteFailure(error);
        console.warn(`Couldn't look for the gear DB record of user ${user.id}; will retry.`, String(error));
      }
    }
  }

  /**
   * Links keep working until they expire. Some mail systems (MIT's included) open links to scan them, which would use
   * up a link that only worked once.
   */
  signIn(token: string, c: Context): void {
    const link = this.#db
      .prepare<[string, string], { user_id: number; email: string }>(
        "SELECT user_id, email FROM login_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
      )
      .get(sha256(token), new Date().toISOString());
    if (!link) {
      throw new AppError(400, "bad_link", "This link has expired. Please ask for a new one.");
    }
    const session = randomToken();
    this.#db
      .prepare("INSERT INTO sessions (token_hash, user_id, email, expires_at) VALUES (?, ?, ?, ?)")
      .run(sha256(session), link.user_id, link.email, fromNow(SESSION_DAYS * DAY_MS));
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

  user(c: Context): SignedInUser {
    const token = getCookie(c, COOKIE);
    const session =
      token &&
      this.#db
        .prepare<[string, string], { user_id: number; email: string }>(
          "SELECT user_id, email FROM sessions WHERE token_hash = ? AND expires_at > ?",
        )
        .get(sha256(token), new Date().toISOString());
    const user = session ? this.#users.byId(session.user_id) : null;
    if (!session || !user) throw new AppError(401, "signed_out", "Please sign in.");
    // Gear DB addresses can be edited by others, so having an admin's address on one's record isn't enough.
    return { ...user, isAdmin: this.#users.isAdminEmail(session.email) };
  }

  admin(c: Context): SignedInUser {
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
