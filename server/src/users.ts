import type { ProfileInput, SettingsDto } from "@bcski/shared";
import type { Db } from "./db.ts";
import type { Participant } from "./upstream/trips.ts";

interface UserRow {
  id: number;
  trips_id: number | null;
  email: string;
  name: string;
  notify_requests: number;
  notify_admin: number;
  saved_profile: string | null;
  geardb_person_id: number | null;
  checks_expire: string | null;
  checks_seen_at: string | null;
}

export interface User {
  id: number;
  /** Their ID on MITOC Trips, which is what identifies them. Null for admins who haven't been looked up yet. */
  tripsId: number | null;
  /** The main address on their trips account, when we last looked. */
  email: string;
  name: string;
  isAdmin: boolean;
  settings: SettingsDto;
  savedProfile: ProfileInput | null;
  geardbPersonId: number | null;
  /** When their frequent flyer checks run out, as of `checksSeenAt`. */
  checksExpire: string | null;
  checksSeenAt: string | null;
}

/** Somebody to send admin emails to. */
export interface AdminContact {
  id: number;
  email: string;
}

const toUser = (row: UserRow, isAdmin: boolean): User => ({
  id: row.id,
  tripsId: row.trips_id,
  email: row.email,
  name: row.name,
  isAdmin,
  settings: { notifyRequests: row.notify_requests === 1, notifyAdmin: row.notify_admin === 1 },
  savedProfile: row.saved_profile ? (JSON.parse(row.saved_profile) as ProfileInput) : null,
  geardbPersonId: row.geardb_person_id,
  checksExpire: row.checks_expire,
  checksSeenAt: row.checks_seen_at,
});

export class Users {
  readonly #db: Db;
  readonly #adminEmails: readonly string[];

  constructor(db: Db, adminEmails: readonly string[]) {
    this.#db = db;
    this.#adminEmails = adminEmails;
    // Admins get notifications even before they first sign in.
    for (const email of adminEmails) if (!this.byAdminEmail(email)) this.#linkAdmin(email, this.#insert(email, email));
  }

  /** Addresses are lowercase throughout. */
  isAdminEmail(email: string): boolean {
    return this.#adminEmails.includes(email);
  }

  #find(column: "id" | "trips_id", value: number): User | null {
    const row = this.#db.prepare<[number], UserRow>(`SELECT * FROM users WHERE ${column} = ?`).get(value);
    return row
      ? toUser(
          row,
          this.#adminEmails.some((email) => this.#adminId(email) === row.id),
        )
      : null;
  }

  #adminId(email: string): number | undefined {
    return this.#db.prepare("SELECT user_id FROM admin_addresses WHERE email = ?").pluck().get(email) as
      number | undefined;
  }

  byId(id: number): User | null {
    return this.#find("id", id);
  }

  byAdminEmail(email: string): User | null {
    const id = this.#adminId(email);
    return id === undefined ? null : this.byId(id);
  }

  #insert(email: string, name: string): number {
    const { lastInsertRowid } = this.#db
      .prepare("INSERT INTO users (email, name, created_at) VALUES (?, ?, ?)")
      .run(email, name, new Date().toISOString());
    return Number(lastInsertRowid);
  }

  #linkAdmin(email: string, userId: number): void {
    this.#db
      .prepare(
        "INSERT INTO admin_addresses (email, user_id) VALUES (?, ?) ON CONFLICT DO UPDATE SET user_id = excluded.user_id",
      )
      .run(email, userId);
  }

  /** Find or create the user for a trips account, and bring their name and address up to date. */
  save({ id: tripsId, name, email: rawEmail }: Participant): User {
    const email = rawEmail.toLowerCase();
    return this.#db.transaction(() => {
      const admin = this.isAdminEmail(email) ? this.byAdminEmail(email) : null;
      const id =
        this.#find("trips_id", tripsId)?.id ?? (admin?.tripsId === null ? admin.id : this.#insert(email, name));
      if (this.isAdminEmail(email)) this.#linkAdmin(email, id);
      this.#db.prepare("UPDATE users SET trips_id = ?, email = ?, name = ? WHERE id = ?").run(tripsId, email, name, id);
      return this.byId(id)!;
    })();
  }

  updateSettings(id: number, settings: Partial<SettingsDto>): void {
    const flag = (value: boolean | undefined) => (value === undefined ? null : Number(value));
    this.#db
      .prepare(
        `UPDATE users SET notify_requests = coalesce(?, notify_requests), notify_admin = coalesce(?, notify_admin)
         WHERE id = ?`,
      )
      .run(flag(settings.notifyRequests), flag(settings.notifyAdmin), id);
  }

  saveProfile(id: number, profile: ProfileInput): void {
    this.#db.prepare("UPDATE users SET saved_profile = ? WHERE id = ?").run(JSON.stringify(profile), id);
  }

  linkGeardbPerson(id: number, personId: number): void {
    this.#db.prepare("UPDATE users SET geardb_person_id = ? WHERE id = ?").run(personId, id);
  }

  /** Whether a gear DB person is already known to be somebody other than this user. */
  isSomeoneElse(personId: number, id: number): boolean {
    return (
      this.#db.prepare("SELECT 1 FROM users WHERE geardb_person_id = ? AND id IS NOT ?").get(personId, id) !== undefined
    );
  }

  saveChecks(id: number, expire: string | null): void {
    this.#db
      .prepare("UPDATE users SET checks_expire = ?, checks_seen_at = ? WHERE id = ?")
      .run(expire, new Date().toISOString(), id);
  }

  adminsToNotify(): AdminContact[] {
    const contacts = new Map<number, AdminContact>();
    for (const email of this.#adminEmails) {
      const user = this.byAdminEmail(email);
      if (user?.settings.notifyAdmin && !contacts.has(user.id)) contacts.set(user.id, { id: user.id, email });
    }
    return [...contacts.values()];
  }
}
