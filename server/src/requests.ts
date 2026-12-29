import { randomBytes } from "node:crypto";
import {
  ACTIVE_STATUSES,
  availability,
  byLengthFit,
  depositWarning,
  describeItems,
  findConflict,
  fittingBoots,
  overlaps,
  seasonOf,
  validateRequest,
  type ActiveRequest,
  type AdminRequestDto,
  type ApproveInput,
  type AssignedGear,
  type CalendarDto,
  type GearItem,
  type GeardbPersonDto,
  type ProfileInput,
  type RequestDetails,
  type RequestDto,
  type RequestEventDto,
  type RequestInput,
  type RequestStatus,
  type ReviewDto,
} from "@bcski/shared";
import type { Db } from "./db.ts";
import { AppError, notFound, UpstreamError } from "./errors.ts";
import type { Inventory, Snapshot } from "./inventory.ts";
import { summarize } from "./gear.ts";
import { assignedRows, type Emails } from "./mail/emails.ts";
import type { GeardbClient, GeardbPerson } from "./upstream/geardb.ts";
import type { User, Users } from "./users.ts";

interface RequestRow {
  id: number;
  user_id: number;
  status: RequestStatus;
  hold_start: string;
  hold_end: string;
  input: string;
  details: string;
  admin_message: string | null;
  assigned: string | null;
  approval_id: number | null;
  created_at: string;
  revision: number;
}

interface EventRow {
  request_id: number;
  at: string;
  actor: string;
  action: string;
  message: string | null;
}

const ACTIVE_SQL = ACTIVE_STATUSES.map((s) => `'${s}'`).join(", ");
const CHECKS_TTL_MS = 10 * 60_000;
const PATIENCE_MS = 3_000;

const OPEN: readonly RequestStatus[] = ["requested", "info_required"];

const conflict = (code: string, message: string) => new AppError(409, code, message);

const fullName = (p: Pick<GeardbPerson, "firstName" | "lastName">) => `${p.firstName} ${p.lastName}`;

const toPerson = (p: GeardbPerson): GeardbPersonDto => ({
  id: p.id,
  name: fullName(p),
  email: p.email ?? "",
  membershipExpires: p.membership?.expires ?? null,
  waiverExpires: p.waiver?.expires ?? null,
});

/** Wait for a refresh that we can do without if the other site is slow or down. */
async function tryTo(what: string, work: Promise<unknown>): Promise<void> {
  const logged = work.catch((error: unknown) => console.warn(`Couldn't ${what}:`, String(error)));
  let timer;
  await Promise.race([logged, new Promise((resolve) => (timer = setTimeout(resolve, PATIENCE_MS)))]);
  clearTimeout(timer);
}

const profileOf = (input: RequestInput): ProfileInput => ({
  equipment: input.equipment,
  height: input.height,
  weight: input.weight,
  gender: input.gender,
  bootSize: input.bootSize,
  experience: input.experience,
  bootPref: input.bootPref,
  bootRanking: input.bootRanking,
  skiPref: input.skiPref,
  lengthMin: input.lengthMin,
  lengthMax: input.lengthMax,
  skiRanking: input.skiRanking,
});

export class Requests {
  readonly #db: Db;
  readonly #users: Users;
  readonly #inventory: Inventory;
  readonly #geardb: GeardbClient;
  readonly #emails: Emails;
  readonly #appUrl: string;
  readonly #today: () => string;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(deps: {
    db: Db;
    users: Users;
    inventory: Inventory;
    geardb: GeardbClient;
    emails: Emails;
    appUrl: string;
    today: () => string;
  }) {
    this.#db = deps.db;
    this.#users = deps.users;
    this.#inventory = deps.inventory;
    this.#geardb = deps.geardb;
    this.#emails = deps.emails;
    this.#appUrl = deps.appUrl;
    this.#today = deps.today;
  }

  /**
   * Run gear DB changes one at a time, so that two people can't be given the same skis. Edits and decisions wait their
   * turn too, so that a request can't change while it's being approved.
   */
  #exclusively<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(work);
    this.#queue = result.catch(() => {});
    return result;
  }

  // Reading

  #row(id: number): RequestRow {
    const row = this.#db.prepare<[number], RequestRow>("SELECT * FROM requests WHERE id = ?").get(id);
    if (!row) throw notFound();
    return row;
  }

  #ownRow(id: number, user: User): RequestRow {
    const row = this.#row(id);
    if (row.user_id !== user.id) throw notFound();
    return row;
  }

  /** A request to decide on. Refuses if the renter has edited it since the admin looked at it. */
  #reviewedRow(id: number, revision: number): RequestRow {
    const row = this.#row(id);
    if (row.revision !== revision) {
      throw conflict("changed", "The renter has edited this request since you opened it. Check it again, then decide.");
    }
    return row;
  }

  #toDtos(rows: RequestRow[]): RequestDto[] {
    const events = new Map<number, RequestEventDto[]>();
    const query = this.#db.prepare<[string], EventRow>(
      "SELECT * FROM request_events WHERE request_id IN (SELECT value FROM json_each(?)) ORDER BY id",
    );
    for (const e of query.all(JSON.stringify(rows.map((r) => r.id)))) {
      const list = events.get(e.request_id) ?? [];
      list.push({ at: e.at, by: e.actor, action: e.action, message: e.message });
      events.set(e.request_id, list);
    }
    return rows.map((row) => {
      const details = JSON.parse(row.details) as RequestDetails;
      const assigned = row.assigned ? (JSON.parse(row.assigned) as AssignedGear) : null;
      return {
        id: row.id,
        status: row.status,
        createdAt: row.created_at,
        details,
        input: JSON.parse(row.input) as RequestInput,
        adminMessage: row.admin_message,
        assigned,
        depositWarning: assigned && this.#depositWarning(row, assigned),
        events: events.get(row.id) ?? [],
      };
    });
  }

  /** The requester is the renter of record, so their checks count even when the gear is for somebody else. */
  #depositWarning(row: RequestRow, assigned: AssignedGear): string | null {
    const requester = this.#users.byId(row.user_id)!;
    if (row.hold_end < this.#today() || requester.checksSeenAt === null) return null;
    return depositWarning(requester.checksExpire, { start: row.hold_start, end: row.hold_end }, assigned.deposit);
  }

  async listFor(user: User): Promise<RequestDto[]> {
    const rows = this.#db
      .prepare<[number], RequestRow>("SELECT * FROM requests WHERE user_id = ? ORDER BY hold_start DESC, id DESC")
      .all(user.id);
    if (rows.some((r) => r.status === "approved" && r.hold_end >= this.#today())) await this.#refreshChecks(user);
    return this.#toDtos(rows);
  }

  /** Pick up frequent flyer checks handed in since. Falls back to what we last saw if the gear DB is slow or down. */
  async #refreshChecks(user: User): Promise<void> {
    if (user.checksSeenAt !== null && Date.now() - Date.parse(user.checksSeenAt) < CHECKS_TTL_MS) return;
    const refresh = this.#findPerson(user).then(
      ({ person }) => person && this.#users.saveChecks(user.id, person.frequentFlyerCheck?.expires ?? null),
    );
    await tryTo(`look up checks for user ${user.id}`, refresh);
  }

  async listAll(): Promise<AdminRequestDto[]> {
    const rows = this.#db.prepare<[], RequestRow>("SELECT * FROM requests ORDER BY hold_start, created_at").all();
    // The gear DB has the last word on what's reserved, so point out approvals deleted over there.
    const approvals = await this.#inventory
      .view()
      .then(({ snapshot }) => new Set(snapshot.approvals.map((a) => a.id)))
      .catch(() => null);
    return this.#toDtos(rows).map((dto, i) => {
      const row = rows[i]!;
      const user = this.#users.byId(row.user_id)!;
      return {
        ...dto,
        revision: row.revision,
        requester: { name: user.name, email: user.email },
        approvalMissing:
          row.status === "approved" &&
          row.hold_end >= this.#today() &&
          approvals !== null &&
          !approvals.has(row.approval_id!),
      };
    });
  }

  /** Everything reserved this season, including approvals that weren't made here. */
  async calendar(): Promise<CalendarDto> {
    const season = seasonOf(this.#today());
    const snapshot = await this.#inventory.viewSeason();
    const requestIds = new Map(
      this.#db
        .prepare<[], { id: number; approval_id: number }>(
          "SELECT id, approval_id FROM requests WHERE approval_id IS NOT NULL",
        )
        .all()
        .map((r) => [r.approval_id, r.id]),
    );
    // Already replaced by another approval, so these would count twice.
    const replaced = new Set(this.#db.prepare("SELECT approval_id FROM stale_approvals").pluck().all());
    const totals = { ski: 0, splitboard: 0, boot: 0 };
    for (const item of snapshot.items()) if (item.kind !== "skins") totals[item.kind]++;
    return {
      ...season,
      totals,
      complete: snapshot.complete,
      reservations: snapshot.approvals
        .filter((a) => overlaps({ start: a.startDate, end: a.endDate }, season) && !replaced.has(a.id))
        .map((a) => ({
          id: a.id,
          start: a.startDate,
          end: a.endDate,
          renter: fullName(a.renter),
          requestId: requestIds.get(a.id) ?? null,
          note: a.note?.trim() || null,
          items: snapshot.itemsOf(a),
        }))
        .filter((r) => r.items.length > 0)
        .sort((a, b) => a.start.localeCompare(b.start) || a.renter.localeCompare(b.renter)),
    };
  }

  /** Gear DB approvals made for this user's requests. */
  approvalIdsOf(user: User): Set<number> {
    const ids = this.#db
      .prepare<[number], number>("SELECT approval_id FROM requests WHERE user_id = ? AND approval_id IS NOT NULL")
      .pluck()
      .all(user.id) as number[];
    return new Set(ids);
  }

  #active(userId: number, except?: number): ActiveRequest[] {
    return this.#db
      .prepare<[number, number], RequestRow>(
        `SELECT * FROM requests WHERE user_id = ? AND id IS NOT ? AND status IN (${ACTIVE_SQL})`,
      )
      .all(userId, except ?? -1)
      .map((r) => ({ id: r.id, hold: { start: r.hold_start, end: r.hold_end } }));
  }

  #outstanding(): { requested: number; infoRequired: number } {
    const count = this.#db.prepare<[string], number>("SELECT count(*) FROM requests WHERE status = ?").pluck();
    return { requested: count.get("requested") as number, infoRequired: count.get("info_required") as number };
  }

  // Writing

  #log(id: number, actor: string, action: string, message: string | null): void {
    this.#db
      .prepare("INSERT INTO request_events (request_id, at, actor, action, message) VALUES (?, ?, ?, ?, ?)")
      .run(id, new Date().toISOString(), actor, action, message || null);
  }

  #setStatus(
    id: number,
    status: RequestStatus,
    by: string,
    action: string,
    message: string | null,
    gear: { assigned: AssignedGear | null; approvalId: number | null } = { assigned: null, approvalId: null },
  ): void {
    this.#db.transaction(() => {
      this.#db
        .prepare(
          `UPDATE requests SET status = ?, admin_message = coalesce(?, admin_message), assigned = ?, approval_id = ?,
             updated_at = ? WHERE id = ?`,
        )
        .run(
          status,
          message || null,
          gear.assigned && JSON.stringify(gear.assigned),
          gear.approvalId,
          new Date().toISOString(),
          id,
        );
      this.#log(id, by, action, message);
    })();
  }

  #validate(user: User, input: RequestInput, snapshot: Snapshot, except?: number): RequestDetails {
    const result = validateRequest(input, {
      today: this.#today(),
      inventory: snapshot.items(),
      active: this.#active(user.id, except),
    });
    if (!result.ok) {
      throw new AppError(422, "invalid", "Some answers need attention.", result.errors);
    }
    return result.details;
  }

  #notifyAdmins(id: number, user: User, details: RequestDetails, updated: { reply: string | null } | null): void {
    this.#emails.newRequest(
      this.#users.adminsToNotify(),
      { id, details, requester: user },
      this.#outstanding(),
      updated,
    );
  }

  async create(user: User, input: RequestInput, saveProfile: boolean): Promise<RequestDto> {
    const { snapshot } = await this.#inventory.view();
    // Nothing below this line awaits, so two simultaneous submissions can't both pass the overlap check.
    const details = this.#validate(user, input, snapshot);
    const now = new Date().toISOString();
    const id = this.#db.transaction(() => {
      const { lastInsertRowid } = this.#db
        .prepare(
          `INSERT INTO requests (user_id, status, hold_start, hold_end, input, details, created_at, updated_at)
           VALUES (?, 'requested', ?, ?, ?, ?, ?, ?)`,
        )
        .run(user.id, details.hold.start, details.hold.end, JSON.stringify(input), JSON.stringify(details), now, now);
      this.#log(Number(lastInsertRowid), user.name, "requested", null);
      if (saveProfile && details.forWhom === "self") this.#users.saveProfile(user.id, profileOf(input));
      return Number(lastInsertRowid);
    })();
    this.#notifyAdmins(id, user, details, null);
    return this.#toDtos([this.#row(id)])[0]!;
  }

  /** Change an undecided request. This also answers a request for more information. */
  update(user: User, id: number, input: RequestInput, saveProfile: boolean, reply: string): Promise<RequestDto> {
    return this.#exclusively(async () => {
      this.#ownRow(id, user);
      const { snapshot } = await this.#inventory.view();
      if (!OPEN.includes(this.#ownRow(id, user).status)) {
        throw conflict("not_editable", "This request has already been decided, so it can't be edited.");
      }
      const details = this.#validate(user, input, snapshot, id);
      this.#db.transaction(() => {
        this.#db
          .prepare(
            `UPDATE requests SET status = 'requested', hold_start = ?, hold_end = ?, input = ?, details = ?,
               updated_at = ?, revision = revision + 1 WHERE id = ?`,
          )
          .run(
            details.hold.start,
            details.hold.end,
            JSON.stringify(input),
            JSON.stringify(details),
            new Date().toISOString(),
            id,
          );
        this.#log(id, user.name, "updated", reply);
        if (saveProfile && details.forWhom === "self") this.#users.saveProfile(user.id, profileOf(input));
      })();
      this.#notifyAdmins(id, user, details, { reply: reply || null });
      return this.#toDtos([this.#row(id)])[0]!;
    });
  }

  cancel(user: User, id: number): Promise<void> {
    return this.#exclusively(async () => {
      const row = this.#ownRow(id, user);
      if (row.status === "approved") {
        this.#assertChangeable(row, await this.#inventory.fresh());
        await this.#geardb.deleteApproval(row.approval_id!);
        this.#inventory.clear();
      } else if (!OPEN.includes(row.status)) {
        throw conflict("not_active", "This request is already closed.");
      }
      this.#setStatus(id, "cancelled", user.name, "cancelled", null);
    });
  }

  requestInfo(admin: User, id: number, revision: number, message: string): Promise<void> {
    return this.#exclusively(async () => {
      const row = this.#reviewedRow(id, revision);
      if (!OPEN.includes(row.status)) throw conflict("not_open", "This request has already been decided.");
      this.#setStatus(id, "info_required", admin.name, "asked for more information", message);
      await this.#notifyRenter(id, message, null);
    });
  }

  /** Deny a request, or revoke an approval. */
  deny(admin: User, id: number, revision: number, message: string): Promise<void> {
    return this.#exclusively(async () => {
      const row = this.#reviewedRow(id, revision);
      if (row.status === "approved") {
        this.#assertChangeable(row, await this.#inventory.fresh());
        await this.#geardb.deleteApproval(row.approval_id!);
        this.#inventory.clear();
      } else if (!OPEN.includes(row.status)) {
        throw conflict("not_open", "This request is already closed.");
      }
      this.#setStatus(id, "denied", admin.name, row.status === "approved" ? "revoked the approval" : "denied", message);
      await this.#notifyRenter(id, message, null);
    });
  }

  /**
   * Remove a request and its history for good. If gear is still set aside for it, that's released. The renter isn't told.
   * `status` is what the admin saw, since deleting an approved request does more than deleting any other.
   */
  delete(admin: User, id: number, revision: number, status: RequestStatus): Promise<void> {
    return this.#exclusively(async () => {
      const row = this.#reviewedRow(id, revision);
      if (row.status !== status) {
        throw conflict("changed", "The status of this request has changed since you opened it. Check it again first.");
      }
      // Once it's over, the approval is part of the gear DB's records, so leave it there.
      if (row.status === "approved" && row.hold_end >= this.#today()) {
        this.#assertChangeable(row, await this.#inventory.fresh());
        await this.#geardb.deleteApproval(row.approval_id!);
        this.#inventory.clear();
      }
      // Its history goes with it.
      this.#db.prepare("DELETE FROM requests WHERE id = ?").run(id);
      console.log(`Request ${id} (${status}) was deleted by user ${admin.id}.`);
    });
  }

  approve(admin: User, id: number, input: ApproveInput): Promise<void> {
    return this.#exclusively(async () => {
      const row = this.#reviewedRow(id, input.revision);
      const details = JSON.parse(row.details) as RequestDetails;
      const requester = this.#users.byId(row.user_id)!;
      if (row.status === "approved" || row.status === "cancelled") {
        throw conflict("not_open", "This request is already closed.");
      }
      if (findConflict(details.hold, this.#active(row.user_id, id))) {
        throw conflict("overlap", "The renter now has another request covering these dates.");
      }
      if (details.hold.end < this.#today()) throw conflict("past", "These dates have passed.");
      if (!input.ski && !input.boots) throw new AppError(422, "no_gear", "Choose the gear to approve.");
      if ((input.ski && !details.items.skis) || (input.boots && !details.items.boots)) {
        throw new AppError(422, "not_requested", `This request is only for ${describeItems(details).toLowerCase()}.`);
      }

      const snapshot = await this.#inventory.fresh();
      const assigned = this.#assign(snapshot, details, input, { allowMissingSkins: input.withoutSkins });
      const person = await this.#resolvePerson(requester, input.personId);
      this.#assertNothingElse(person, details, assigned, snapshot);
      // From here on, they're tied to this person by ID, whatever happens to anybody's email addresses.
      this.#users.linkGeardbPerson(requester.id, person.id);
      this.#users.saveChecks(requester.id, person.frequentFlyerCheck?.expires ?? null);
      const approvalId = await this.#createApproval(row, person.id, assigned, admin.name);

      this.#setStatus(id, "approved", admin.name, "approved", input.message, { assigned, approvalId });
      await this.#notifyRenter(id, input.message, snapshot);
    });
  }

  /** Swap approved gear for something else that's free. */
  modify(user: User, id: number, change: { ski: string | null; boots: string | null }): Promise<void> {
    return this.#exclusively(async () => {
      const row = this.#ownRow(id, user);
      if (row.status !== "approved") throw conflict("not_approved", "Only approved reservations can be modified.");
      const details = JSON.parse(row.details) as RequestDetails;
      const current = JSON.parse(row.assigned!) as AssignedGear;
      if ((change.ski === null) !== (current.ski === null) || (change.boots === null) !== (current.boots === null)) {
        throw new AppError(422, "different_gear", "You can swap items, but not add or remove them.");
      }
      if (change.ski === current.ski && change.boots === current.boots) return;

      const snapshot = await this.#inventory.fresh();
      const renter = this.#assertChangeable(row, snapshot);
      if (renter === null) {
        throw conflict(
          "approval_missing",
          "This approval is no longer in the gear database. Please contact the admins.",
        );
      }
      const oldApproval = row.approval_id!;
      const assigned = this.#assign(snapshot, details, change, { swapping: current, exceptApproval: oldApproval });

      // The gear DB can't edit approvals. Make the new one first, so that a failure never leaves the renter with none.
      const approvalId = await this.#createApproval(row, renter, assigned, this.#approverOf(id));
      const describe = (gear: AssignedGear) => [gear.ski, gear.boots, ...gear.skins].filter(Boolean).join(", ");
      this.#setStatus(id, "approved", user.name, "changed the gear", `${describe(current)} → ${describe(assigned)}`, {
        assigned,
        approvalId,
      });
      // That message was for the history, not a message from an admin.
      this.#db.prepare("UPDATE requests SET admin_message = ? WHERE id = ?").run(row.admin_message, id);
      this.#db
        .prepare("INSERT INTO stale_approvals (approval_id, request_id, created_at) VALUES (?, ?, ?)")
        .run(oldApproval, id, new Date().toISOString());
      await this.#deleteStale();
    });
  }

  /** Retry deleting approvals we replaced. Runs after every swap and periodically. */
  cleanUp(): Promise<void> {
    return this.#exclusively(() => this.#deleteStale());
  }

  async #deleteStale(): Promise<void> {
    const ids = this.#db.prepare<[], number>("SELECT approval_id FROM stale_approvals").pluck().all() as number[];
    for (const approvalId of ids) {
      try {
        await this.#geardb.deleteApproval(approvalId);
        this.#db.prepare("DELETE FROM stale_approvals WHERE approval_id = ?").run(approvalId);
      } catch (error) {
        console.error(`Couldn't delete replaced approval ${approvalId}; will retry.`, error);
      }
    }
    if (ids.length > 0) this.#inventory.clear();
  }

  // Gear DB

  /** Refuse changes once the gear is out or the dates are over. Returns the gear DB person holding the approval. */
  #assertChangeable(row: RequestRow, snapshot: Snapshot): number | null {
    if (row.hold_end < this.#today()) throw conflict("past", "This reservation is over.");
    const approval = snapshot.approval(row.approval_id!);
    // Somebody removed it in the gear DB itself.
    if (!approval) return null;
    const assigned = JSON.parse(row.assigned!) as AssignedGear;
    for (const id of [assigned.ski, assigned.boots, ...assigned.skins]) {
      if (id && snapshot.item(id)?.checkedOutTo?.id === approval.renter.id) {
        throw conflict("picked_up", `${id} has already been picked up, so this can't be changed any more.`);
      }
    }
    return approval.renter.id;
  }

  #assign(
    snapshot: Snapshot,
    details: RequestDetails,
    gear: { ski: string | null; boots: string | null },
    options: { allowMissingSkins?: boolean; swapping?: AssignedGear; exceptApproval?: number },
  ): AssignedGear {
    const { swapping, exceptApproval } = options;
    if (!snapshot.complete) {
      throw new AppError(
        503,
        "approvals_incomplete",
        "The gear database left out some approvals when it listed them, so this gear might be taken already. Please try again later, or ask an admin to check there.",
      );
    }
    // A swap may go between skis and splitboards; an approval has to match what was asked for.
    const kinds = swapping ? (["ski", "splitboard"] as const) : ([details.equipment] as const);
    for (const [id, allowed] of [
      [gear.ski, kinds],
      [gear.boots, ["boot"] as const],
    ] as const) {
      const problem = id && snapshot.problemWith(id, allowed, details.hold, exceptApproval);
      if (problem) throw conflict("unavailable", problem);
    }

    const withSkins = (skins: string[]): AssignedGear => ({
      ...gear,
      skins,
      deposit: [gear.ski, gear.boots, ...skins].reduce(
        (sum, id) => sum + ((id && snapshot.item(id)?.depositAmount) || 0),
        0,
      ),
    });
    if (!gear.ski) return withSkins([]);
    if (swapping && gear.ski === swapping.ski) return withSkins(swapping.skins);
    const skins = snapshot.skinsFor(gear.ski, details.hold, exceptApproval);
    // Renters can't do anything about skins missing from the gear DB, so that doesn't stop them from swapping.
    const tolerated = swapping ? skins.problem === "none-on-file" : options.allowMissingSkins;
    if (skins.problem && !tolerated) {
      throw conflict(
        "skins",
        skins.problem === "unavailable"
          ? `The skins for ${gear.ski} aren't available for those dates.`
          : `No skins in the gear database are marked as being for ${gear.ski}.`,
      );
    }
    return withSkins(skins.ids);
  }

  /** The requester's gear DB record. People from when MITOC Trips was used to sign in may only have an address. */
  async #findPerson(user: User): Promise<{ person: GeardbPerson; problem: null } | { person: null; problem: string }> {
    const linked = user.geardbPersonId !== null && (await this.#geardb.person(user.geardbPersonId));
    if (linked) return { person: linked, problem: null };
    const matches = await this.#geardb.peopleWithEmail(user.email);
    const [match] = matches;
    if (!match) return { person: null, problem: `Nobody in the gear database has the email address ${user.email}.` };
    if (matches.length > 1) {
      return { person: null, problem: `Several people in the gear database have the email address ${user.email}.` };
    }
    // That may not be the same person any more.
    if (this.#users.isSomeoneElse(match.id, user.id)) {
      return {
        person: null,
        problem: `${user.email} leads to ${fullName(match)} in the gear database, who has another account here.`,
      };
    }
    return { person: match, problem: null };
  }

  async #resolvePerson(requester: User, personId: number | null): Promise<GeardbPerson> {
    if (personId !== null) {
      const person = await this.#geardb.person(personId);
      if (!person) throw conflict("no_person", "That person is no longer in the gear database.");
      if (this.#users.isSomeoneElse(person.id, requester.id)) {
        throw conflict(
          "other_account",
          `${fullName(person)} has another account here. Deny this request, and ask them to make it again after signing in with ${person.email ?? "the address on their gear database record"}.`,
        );
      }
      return person;
    }
    const { person, problem } = await this.#findPerson(requester);
    if (!person) throw conflict("no_person", problem);
    return person;
  }

  /** One set of gear per person, counting approvals that were made directly in the gear DB. */
  #assertNothingElse(person: GeardbPerson, details: RequestDetails, assigned: AssignedGear, snapshot: Snapshot): void {
    // Compare with the trip itself: approvals made by hand often start on the day the last rental is returned.
    const held = snapshot.approvals
      .filter((a) => a.renter.id === person.id && overlaps({ start: a.startDate, end: a.endDate }, details.trip))
      .flatMap((a) => snapshot.itemsOf(a))
      .filter(({ kind }) => (kind === "boot" ? assigned.boots : kind !== "skins" && assigned.ski));
    if (held.length > 0) {
      throw conflict(
        "one_per_person",
        `${fullName(person)} is already approved for ${held.map((h) => h.label).join(", ")} on these dates. Each member can only rent one set of gear at a time.`,
      );
    }
  }

  /** The admin who approved a request, by name. */
  #approverOf(id: number): string {
    return this.#db
      .prepare("SELECT actor FROM request_events WHERE request_id = ? AND action = 'approved' ORDER BY id DESC LIMIT 1")
      .pluck()
      .get(id) as string;
  }

  /** Create an approval and return its ID. The reference in the note tells us which one is ours. */
  async #createApproval(row: RequestRow, personId: number, assigned: AssignedGear, approver: string): Promise<number> {
    const details = JSON.parse(row.details) as RequestDetails;
    const reference = `R${row.id}-${randomBytes(4).toString("hex")}`;
    const forOther = details.renterName ? ` Gear is for ${details.renterName}.` : "";
    const note = `Reservation approved by ${approver} via ${new URL(this.#appUrl).host}.${forOther} [${reference}]`;
    const gearIds = [assigned.ski, assigned.boots, ...assigned.skins].filter((id) => id !== null);

    let failure: unknown = null;
    try {
      await this.#geardb.createApproval({
        personId,
        startDate: row.hold_start,
        endDate: row.hold_end,
        note,
        gearIds,
      });
    } catch (error) {
      // A timeout doesn't tell us whether it went through, so look before giving up.
      if (!(error instanceof UpstreamError) || error.needsToken) throw error;
      failure = error;
    }
    this.#inventory.clear();
    const created = (await this.#geardb.approvalsFor(personId)).find((a) => a.note?.includes(`[${reference}]`));
    if (created) return created.id;
    throw failure ?? new UpstreamError("geardb", `Approval ${reference} was accepted but isn't listed`);
  }

  async #notifyRenter(id: number, message: string | null, snapshot: Snapshot | null): Promise<void> {
    const row = this.#row(id);
    // Their address may have changed since they last signed in, and may even be somebody else's by now.
    const { geardbPersonId } = this.#users.byId(row.user_id)!;
    if (geardbPersonId !== null) {
      const refresh = this.#geardb.person(geardbPersonId).then((person) => {
        if (person?.email) this.#users.save({ ...person, email: person.email });
      });
      await tryTo(`refresh the address of user ${row.user_id}`, refresh);
    }
    const dto = this.#toDtos([row])[0]!;
    const describe = (gearId: string) => {
      const item = snapshot?.item(gearId);
      if (!item) return gearId;
      const { model, size } = summarize(item);
      return [gearId, model, size].filter(Boolean).join(" · ");
    };
    this.#emails.decision(
      this.#users.byId(row.user_id)!,
      { ...dto, gear: assignedRows(dto.assigned, describe) },
      message || null,
    );
  }

  async review(id: number): Promise<ReviewDto> {
    const row = this.#row(id);
    const details = JSON.parse(row.details) as RequestDetails;
    const requester = this.#users.byId(row.user_id)!;
    const [snapshot, { person, problem }] = await Promise.all([this.#inventory.fresh(), this.#findPerson(requester)]);
    const candidates = person ? [] : await this.#geardb.searchPeople(requester.name);

    const free = snapshot.items().filter((item) => availability(item, details.hold, this.#today()) === "available");
    const skis = free.filter((item) => item.kind === details.equipment);
    const skins: ReviewDto["skins"] = {};
    for (const { id: ski } of details.items.skis ? skis : []) {
      const match = snapshot.skinsFor(ski, details.hold);
      const problems = {
        "none-on-file": "No skins are marked as being for these in the gear database.",
        unavailable: "The skins for these are reserved, broken or missing.",
      };
      skins[ski] = { ids: match.ids, problem: match.problem && problems[match.problem] };
    }
    return {
      person: person && toPerson(person),
      personProblem: problem,
      candidates: candidates.map(toPerson),
      suggestedSkis: details.items.skis ? suggestSkis(skis, details) : [],
      suggestedBoots: details.items.boots ? suggestBoots(free, details) : [],
      freeBoots: free.filter((item) => item.kind === "boot").map((item) => item.id),
      skins,
      typeApprovals: snapshot.typeApprovals(
        [
          ...(details.items.skis ? [details.equipment, "skins" as const] : []),
          ...(details.items.boots ? ["boot" as const] : []),
        ],
        details.hold,
      ),
    };
  }
}

const inRankedOrder = (ranking: string[], free: GearItem[]) =>
  ranking.filter((id) => free.some((item) => item.id === id));

function suggestSkis(free: GearItem[], { skiPref, heightCm, equipment }: RequestDetails): string[] {
  if (skiPref?.mode === "ranked") return inRankedOrder(skiPref.ranking, free);
  const inRange =
    skiPref?.mode === "length"
      ? free.filter((i) => i.lengthCm !== null && i.lengthCm >= skiPref.min && i.lengthCm <= skiPref.max)
      : free.filter((i) => i.lengthCm !== null);
  return byLengthFit(inRange, heightCm, equipment).map((i) => i.id);
}

function suggestBoots(free: GearItem[], { bootPref, bootSize }: RequestDetails): string[] {
  if (bootPref?.mode === "ranked") return inRankedOrder(bootPref.ranking, free);
  return fittingBoots(free, bootSize!).map((i) => i.id);
}
