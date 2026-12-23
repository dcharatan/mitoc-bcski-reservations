import type { Db } from "./db.ts";
import { AppError } from "./errors.ts";

export interface Limit {
  max: number;
  windowMs: number;
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export const LIMITS = {
  /** Addresses that work without signing in, per visitor. */
  signedOut: { max: 10, windowMs: 10 * MINUTE_MS },
  /** New and edited requests, per user. Each one emails every admin. */
  submissions: { max: 20, windowMs: DAY_MS },
  /** Swaps and cancellations, per user. Each one takes several calls to the gear DB, and others have to wait for them. */
  gearChanges: { max: 10, windowMs: 10 * MINUTE_MS },
} satisfies Record<string, Limit>;

const LONGEST_WINDOW_MS = Math.max(...Object.values(LIMITS).map((l) => l.windowMs));

/** Counts attempts in the database, because on Cloudflare the memory may be cleared between them. */
export class RateLimiter {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  /** Refuse if `key` has been used too often lately. */
  check(key: string, { max, windowMs }: Limit): void {
    this.purge();
    const count = this.#db
      .prepare("SELECT count(*) FROM attempts WHERE key = ? AND at >= ?")
      .pluck()
      .get(key, Date.now() - windowMs) as number;
    if (count >= max) {
      const wait = windowMs >= DAY_MS ? "try again tomorrow" : "wait a few minutes";
      throw new AppError(429, "too_many_attempts", `Too many attempts. Please ${wait}.`);
    }
    this.#db.prepare("INSERT INTO attempts (key, at) VALUES (?, ?)").run(key, Date.now());
  }

  purge(): void {
    this.#db.prepare("DELETE FROM attempts WHERE at < ?").run(Date.now() - LONGEST_WINDOW_MS);
  }
}
