import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";

export type Db = Database.Database;

/** Applied in order, once each. Only ever append to this list. */
const MIGRATIONS = [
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
];

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  const version = db.pragma("user_version", { simple: true }) as number;
  db.transaction(() => {
    for (const sql of MIGRATIONS.slice(version)) db.exec(sql);
    db.pragma(`user_version = ${MIGRATIONS.length}`);
  })();
  return db;
}
