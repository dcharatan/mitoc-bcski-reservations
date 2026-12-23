/** The part of better-sqlite3 that we use. `worker/sqlite.ts` does the same on top of Cloudflare's SQLite. */
export interface Db {
  prepare<Params extends unknown[] = unknown[], Row = unknown>(sql: string): Statement<Params, Row>;
  transaction<T>(work: () => T): () => T;
}

export interface Statement<Params extends unknown[], Row> {
  get(...params: Params): Row | undefined;
  all(...params: Params): Row[];
  run(...params: Params): { changes: number; lastInsertRowid: number | bigint };
  /** Return just the first column of each row. */
  pluck(): Statement<Params, Row>;
}

/** Applied in order, once each. Only ever append to this list. */
export const MIGRATIONS = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    -- Who this is, on MITOC Trips. Addresses can move between accounts there, so they don't identify anybody.
    -- Only null for admins who haven't been looked up yet.
    trips_id INTEGER UNIQUE,
    -- Their main address when we last looked.
    email TEXT NOT NULL,
    name TEXT NOT NULL,
    notify_requests INTEGER NOT NULL DEFAULT 1,
    notify_admin INTEGER NOT NULL DEFAULT 1,
    saved_profile TEXT,
    -- Set when their first request is approved.
    geardb_person_id INTEGER,
    -- When their frequent flyer checks run out (null if none), as of the last time we looked.
    checks_expire TEXT,
    checks_seen_at TEXT,
    created_at TEXT NOT NULL
  );

  -- Which user each address in ADMIN_EMAILS belongs to. That makes them an admin.
  CREATE TABLE admin_addresses (
    email TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id)
  );

  CREATE TABLE login_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    -- Set when they sign out, after which the link no longer works.
    used_at TEXT
  );

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL
      CHECK (status IN ('requested', 'info_required', 'approved', 'denied', 'cancelled')),
    hold_start TEXT NOT NULL,
    hold_end TEXT NOT NULL,
    input TEXT NOT NULL,
    details TEXT NOT NULL,
    admin_message TEXT,
    assigned TEXT,
    approval_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX requests_by_user ON requests(user_id, status);

  CREATE TABLE request_events (
    id INTEGER PRIMARY KEY,
    request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    message TEXT
  );
  CREATE INDEX events_by_request ON request_events(request_id);

  -- Session tokens for the trips site and the gear DB, encrypted with APP_SECRET.
  CREATE TABLE credentials (
    service TEXT PRIMARY KEY CHECK (service IN ('trips', 'geardb')),
    token TEXT NOT NULL,
    account TEXT,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    checked_at TEXT,
    error TEXT
  );

  -- Our own gear DB approvals that were replaced or cancelled but couldn't be deleted yet.
  CREATE TABLE stale_approvals (
    approval_id INTEGER PRIMARY KEY,
    request_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  `
  -- The latest lists from the gear DB, as JSON. On Cloudflare, whatever is only in memory is gone after a quiet spell.
  -- If their format changes, add a migration that empties this.
  CREATE TABLE cache (
    name TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  );

  -- Recent uses of rate-limited addresses.
  CREATE TABLE attempts (
    key TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX attempts_by_key ON attempts(key, at);
  `,
  `
  -- Goes up whenever the renter edits the request, so that admins can't decide on a version they haven't seen.
  ALTER TABLE requests ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
  `,
];
