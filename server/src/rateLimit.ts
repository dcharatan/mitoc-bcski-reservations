import type { Db } from "./db.ts";
import { AppError } from "./errors.ts";

const WINDOW_MS = 10 * 60_000;
const MAX_ATTEMPTS = 10;

/** Counts attempts in the database, because on Cloudflare the memory may be cleared between them. */
export class RateLimiter {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  /** Refuse if `key` has been used too often in the last ten minutes. */
  check(key: string): void {
    this.purge();
    const count = this.#db.prepare("SELECT count(*) FROM attempts WHERE key = ?").pluck().get(key) as number;
    if (count >= MAX_ATTEMPTS) {
      throw new AppError(429, "too_many_attempts", "Too many attempts. Please wait a few minutes.");
    }
    this.#db.prepare("INSERT INTO attempts (key, at) VALUES (?, ?)").run(key, Date.now());
  }

  purge(): void {
    this.#db.prepare("DELETE FROM attempts WHERE at < ?").run(Date.now() - WINDOW_MS);
  }
}
