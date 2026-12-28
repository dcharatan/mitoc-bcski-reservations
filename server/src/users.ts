import type { ProfileInput, SettingsDto } from "@bcski/shared";
import type { Db } from "./db.ts";
import type { FoundPerson } from "./upstream/geardb.ts";

interface UserRow {
  id: number;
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
  /** The main address on their gear DB record, when we last looked. */
  email: string;
  name: string;
  settings: SettingsDto;
  savedProfile: ProfileInput | null;
  /**
   * Their gear DB record, which is what identifies them. Null for admins who haven't been looked up yet, and for people
   * from when MITOC Trips was used to sign in.
   */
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

const toUser = (row: UserRow): User => ({
  id: row.id,
  email: row.email,
  name: row.name,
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

  #find(column: "id" | "geardb_person_id", value: number): User | null {
    const row = this.#db.prepare<[number], UserRow>(`SELECT * FROM users WHERE ${column} = ?`).get(value);
    return row ? toUser(row) : null;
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

  /** Somebody we don't have a gear DB record for yet. */
  #unlinked(email: string): number | undefined {
    return this.#db
      .prepare("SELECT id FROM users WHERE email = ? AND geardb_person_id IS NULL ORDER BY id DESC LIMIT 1")
      .pluck()
      .get(email) as number | undefined;
  }

  /** Find or create the user for a gear DB record, and bring their name and address up to date. */
  save(person: FoundPerson & { email: string }): User {
    const email = person.email.toLowerCase();
    const name = `${person.firstName} ${person.lastName}`;
    return this.#db.transaction(() => {
      const id = this.#find("geardb_person_id", person.id)?.id ?? this.#unlinked(email) ?? this.#insert(email, name);
      if (this.isAdminEmail(email)) this.#linkAdmin(email, id);
      this.#db
        .prepare("UPDATE users SET geardb_person_id = ?, email = ?, name = ? WHERE id = ?")
        .run(person.id, email, name, id);
      return this.byId(id)!;
    })();
  }

  /** People who have requests from when MITOC Trips was used to sign in, but no gear DB record yet. */
  unlinkedWithRequests(): User[] {
    return this.#db
      .prepare<[], UserRow>(
        "SELECT * FROM users WHERE geardb_person_id IS NULL AND id IN (SELECT user_id FROM requests)",
      )
      .all()
      .map(toUser);
  }

  /** Tie such a user to a gear DB record. If somebody has signed in with that already, they get the requests. */
  adopt(id: number, personId: number): void {
    this.#db.transaction(() => {
      const owner = this.#find("geardb_person_id", personId);
      if (!owner) return this.linkGeardbPerson(id, personId);
      this.#db.prepare("UPDATE requests SET user_id = ? WHERE user_id = ?").run(owner.id, id);
      this.#db
        .prepare(
          "UPDATE users SET saved_profile = coalesce(saved_profile, (SELECT saved_profile FROM users WHERE id = ?)) WHERE id = ?",
        )
        .run(id, owner.id);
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
