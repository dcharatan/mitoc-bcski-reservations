import type { ConnectionDto, ServiceName } from "@bcski/shared";
import { decrypt, encrypt } from "./crypto.ts";
import type { Db } from "./db.ts";
import { AppError, UpstreamError } from "./errors.ts";
import type { GeardbClient } from "./upstream/geardb.ts";

interface CredentialRow {
  service: ServiceName;
  token: string;
  account: string | null;
  updated_by: string;
  updated_at: string;
  checked_at: string | null;
  error: string | null;
}

export const SERVICES: readonly ServiceName[] = ["geardb"];

/** The admin-provided session token for the gear DB, and whether it still works. */
export class Connections {
  readonly #db: Db;
  readonly #secret: string;
  /** Called once when a working token stops working. */
  onLost: (service: ServiceName) => void = () => {};

  constructor(db: Db, secret: string) {
    this.#db = db;
    this.#secret = secret;
  }

  #row(service: ServiceName): CredentialRow | undefined {
    return this.#db.prepare<[string], CredentialRow>("SELECT * FROM credentials WHERE service = ?").get(service);
  }

  token(service: ServiceName): string {
    const row = this.#row(service);
    if (!row) throw new UpstreamError(service, "No token stored", true);
    try {
      return decrypt(this.#secret, row.token);
    } catch {
      throw new UpstreamError(service, "Stored token can't be decrypted; was APP_SECRET changed?", true);
    }
  }

  /** Never includes the token itself. */
  status(service: ServiceName): ConnectionDto {
    const row = this.#row(service);
    return {
      service,
      configured: row !== undefined,
      ok: row !== undefined && row.error === null,
      account: row?.account ?? null,
      error: row?.error ?? null,
      updatedBy: row?.updated_by ?? null,
      updatedAt: row?.updated_at ?? null,
      checkedAt: row?.checked_at ?? null,
    };
  }

  save(service: ServiceName, token: string, account: string | null, by: string): void {
    const now = new Date().toISOString();
    this.#db
      .prepare(
        `INSERT INTO credentials (service, token, account, updated_by, updated_at, checked_at, error)
         VALUES (?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT (service) DO UPDATE SET token = excluded.token, account = excluded.account,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at,
           checked_at = excluded.checked_at, error = NULL`,
      )
      .run(service, encrypt(this.#secret, token), account, by, now, now);
  }

  remove(service: ServiceName): void {
    this.#db.prepare("DELETE FROM credentials WHERE service = ?").run(service);
  }

  markWorking(service: ServiceName): void {
    this.#db
      .prepare("UPDATE credentials SET error = NULL, checked_at = ? WHERE service = ?")
      .run(new Date().toISOString(), service);
  }

  /** Record that a token was turned down. Other failures (site down) don't count against it. */
  noteFailure(error: unknown): void {
    if (!(error instanceof UpstreamError) || !error.needsToken) return;
    const { changes } = this.#db
      .prepare("UPDATE credentials SET error = ?, checked_at = ? WHERE service = ? AND error IS NULL")
      .run("The site no longer accepts this token. It has probably expired.", new Date().toISOString(), error.service);
    if (changes > 0) this.onLost(error.service);
  }
}

/** Check a token with the gear DB before storing it. Returns the name of the account it belongs to. */
export async function testToken(token: string, geardb: GeardbClient): Promise<string> {
  const rejected = (message: string) => new AppError(400, "bad_token", message);
  const account = await geardb.whoAmI(token);
  if (!account) throw rejected("The gear database didn't accept this token. Are you signed in there?");
  if (!account.canApprove) {
    throw rejected(`${account.name}'s account can't approve restricted gear, so it can't be used here.`);
  }
  return account.name;
}
