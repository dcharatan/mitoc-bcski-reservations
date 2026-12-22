import {
  addDays,
  KIND_LABEL,
  overlaps,
  type CalendarItem,
  type DateRange,
  type GearItem,
  type GearKind,
  type ItemKind,
  type GearReportDto,
  MAX_RANGE_DAYS,
  seasonOf,
} from "@bcski/shared";
import type { Db } from "./db.ts";
import { UpstreamError } from "./errors.ts";
import {
  conditionOf,
  classify,
  gearReport,
  isUsable,
  parseBootSize,
  parseLengthCm,
  skisForSkins,
  summarize,
} from "./gear.ts";
import type { ApprovalList, GeardbApproval, GeardbClient, GeardbItem, KnownApproval } from "./upstream/geardb.ts";

const GEAR_TTL_MS = 5 * 60_000;
const APPROVALS_TTL_MS = 60_000;
/** For what rarely changes: past approvals and retired gear. */
const HISTORY_TTL_MS = 30 * 60_000;

/** Caches one upstream list in the database, and keeps serving the last good copy if the site goes down. */
class Cached<T> {
  #value: { data: T; at: number } | null;
  #pending: Promise<T> | null = null;
  readonly #db: Db;
  readonly #name: string;
  readonly #load: () => Promise<T>;
  readonly #ttl: number;
  readonly #onError: (error: unknown) => void;

  constructor(db: Db, name: string, load: () => Promise<T>, ttl: number, onError: (error: unknown) => void) {
    this.#db = db;
    this.#name = name;
    this.#load = load;
    this.#ttl = ttl;
    this.#onError = onError;
    const saved = db
      .prepare<[string], { data: string; fetched_at: number }>("SELECT data, fetched_at FROM cache WHERE name = ?")
      .get(name);
    this.#value = saved ? { data: JSON.parse(saved.data) as T, at: saved.fetched_at } : null;
  }

  fresh(): Promise<T> {
    this.#pending ??= this.#load()
      .then((data) => {
        this.#value = { data, at: Date.now() };
        this.#db
          .prepare("INSERT OR REPLACE INTO cache (name, data, fetched_at) VALUES (?, ?, ?)")
          .run(this.#name, JSON.stringify(data), this.#value.at);
        return data;
      })
      .finally(() => (this.#pending = null));
    return this.#pending;
  }

  async get(): Promise<{ data: T; at: number; stale: boolean }> {
    if (this.#value && Date.now() - this.#value.at < this.#ttl) return { ...this.#value, stale: false };
    try {
      await this.fresh();
      return { ...this.#value!, stale: false };
    } catch (error) {
      if (!this.#value) throw error;
      this.#onError(error);
      return { ...this.#value, stale: true };
    }
  }

  clear(): void {
    this.#value = null;
    this.#db.prepare("DELETE FROM cache WHERE name = ?").run(this.#name);
  }
}

export type SkinsProblem = "none-on-file" | "unavailable";

export interface SkinsMatch {
  ids: string[];
  problem: SkinsProblem | null;
}

const KIND_ORDER: Record<ItemKind, number> = { ski: 0, splitboard: 1, boot: 2, skins: 3 };

/** The skis, splitboards, boots and skins among some gear, by type and size. */
function toGearItems(gear: readonly GeardbItem[], reservations: ReadonlyMap<string, GearItem["reservations"]>) {
  return gear
    .flatMap((g): GearItem[] => {
      const kind = classify(g.type);
      const condition = conditionOf(g);
      if (kind === null || condition === null) return [];
      const { id, model, size } = summarize(g);
      const specification = g.specification ?? "";
      return [
        {
          id,
          kind,
          condition,
          typeName: g.type.typeName,
          model,
          size,
          lengthCm: kind === "boot" ? null : parseLengthCm(size, specification),
          mondo: kind === "boot" ? parseBootSize(size, specification) : null,
          picture: g.picture ?? null,
          deposit: g.depositAmount ?? null,
          checkedOut: g.checkedOutTo != null,
          reservations: reservations.get(id) ?? [],
        },
      ];
    })
    .sort(
      (a, b) =>
        KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
        (a.lengthCm ?? a.mondo ?? Infinity) - (b.lengthCm ?? b.mondo ?? Infinity) ||
        a.id.localeCompare(b.id),
    );
}

/** A consistent view of the gear and who has it when. */
export class Snapshot {
  readonly gear: readonly GeardbItem[];
  readonly approvals: readonly GeardbApproval[];
  /** Whether those are all the approvals. If not, there's no telling what's free. */
  readonly complete: boolean;
  readonly #byId: Map<string, GeardbItem>;

  constructor(gear: readonly GeardbItem[], { approvals, complete }: ApprovalList) {
    this.gear = gear;
    this.approvals = approvals;
    this.complete = complete;
    this.#byId = new Map(gear.map((g) => [g.id, g]));
  }

  item(id: string): GeardbItem | undefined {
    return this.#byId.get(id);
  }

  approval(id: number): GeardbApproval | undefined {
    return this.approvals.find((a) => a.id === id);
  }

  /** The ski gear in an approval, whether it's for a specific item or for any item of a type. */
  itemsOf(approval: GeardbApproval): CalendarItem[] {
    return approval.items.flatMap((entry): CalendarItem[] => {
      if (entry.type === "gearType") {
        const { quantity, gearType } = entry.item;
        const kind = classify(gearType);
        return kind ? [{ kind, id: null, label: gearType.typeName, quantity }] : [];
      }
      const { id, type } = entry.item.gearItem;
      const known = type ?? this.item(id)?.type;
      const kind = known && classify(known);
      return kind ? [{ kind, id, label: id, quantity: 1 }] : [];
    });
  }

  /** Gear people can reserve. `myApprovals` marks the viewer's own reservations. */
  items(myApprovals: ReadonlySet<number> = new Set()): GearItem[] {
    return this.#describe("usable", myApprovals);
  }

  /** Gear that would be there if it weren't broken. */
  broken(myApprovals: ReadonlySet<number> = new Set()): GearItem[] {
    return this.#describe("broken", myApprovals);
  }

  #describe(condition: GearItem["condition"], myApprovals: ReadonlySet<number>): GearItem[] {
    const reservations = new Map<string, GearItem["reservations"]>();
    for (const a of this.approvals) {
      for (const entry of a.items) {
        if (entry.type !== "specificItem") continue;
        const id = entry.item.gearItem.id;
        const list = reservations.get(id) ?? [];
        list.push({ start: a.startDate, end: a.endDate, mine: myApprovals.has(a.id) });
        reservations.set(id, list);
      }
    }
    return toGearItems(
      this.gear.filter((g) => conditionOf(g) === condition),
      reservations,
    );
  }

  /** Why an item can't be held over a period, or null if it can. Ignores `exceptApproval`. */
  problemWith(id: string, kinds: readonly GearKind[], hold: DateRange, exceptApproval?: number): string | null {
    const item = this.item(id);
    const kind = item && classify(item.type);
    if (!item || !kind || kind === "skins" || !kinds.includes(kind)) {
      return `${id} isn't ${kinds.map((k) => KIND_LABEL[k].toLowerCase()).join(" or ")} in the gear database.`;
    }
    if (!isUsable(item)) return `${id} is marked broken, missing or retired.`;
    return this.#isReserved(id, hold, exceptApproval) ? `${id} is already reserved for those dates.` : null;
  }

  #isReserved(id: string, hold: DateRange, exceptApproval?: number): boolean {
    return this.approvals.some(
      (a) =>
        a.id !== exceptApproval &&
        overlaps({ start: a.startDate, end: a.endDate }, hold) &&
        a.items.some((i) => i.type === "specificItem" && i.item.gearItem.id === id),
    );
  }

  skinsFor(ski: string, hold: DateRange, exceptApproval?: number): SkinsMatch {
    const paired = this.gear.filter((g) => classify(g.type) === "skins" && skisForSkins(g).includes(ski));
    if (paired.length === 0) return { ids: [], problem: "none-on-file" };
    const free = paired.filter((s) => isUsable(s) && !this.#isReserved(s.id, hold, exceptApproval));
    // If several pairs are cut for the same skis, one is enough.
    return free[0] ? { ids: [free[0].id], problem: null } : { ids: [], problem: "unavailable" };
  }

  /** Approvals for "any N of this type": nobody can tell which items they will take. */
  typeApprovals(kinds: readonly ReturnType<typeof classify>[], hold: DateRange): string[] {
    return this.approvals
      .filter((a) => overlaps({ start: a.startDate, end: a.endDate }, hold))
      .flatMap((a) =>
        a.items.flatMap((i) =>
          i.type === "gearType" && kinds.includes(classify(i.item.gearType))
            ? [`${i.item.quantity} × ${i.item.gearType.typeName} for ${a.renter.firstName} ${a.renter.lastName}`]
            : [],
        ),
      );
  }
}

export interface InventoryOptions {
  db: Db;
  known: () => KnownApproval[];
  today: () => string;
  onError: (error: unknown) => void;
}

export class Inventory {
  readonly #gear: Cached<GeardbItem[]>;
  readonly #retired: Cached<GeardbItem[]>;
  readonly #approvals: Cached<ApprovalList>;
  readonly #pastApprovals: Cached<GeardbApproval[]>;
  readonly #today: () => string;

  constructor(client: GeardbClient, { db, known, today, onError }: InventoryOptions) {
    // Long enough before the season to catch everything that runs into it.
    const since = () => addDays(seasonOf(today()).start, -MAX_RANGE_DAYS);
    this.#gear = new Cached(db, "gear", () => loadGear(client, { retired: false }), GEAR_TTL_MS, onError);
    this.#retired = new Cached(db, "retired", () => loadGear(client, { retired: true }), HISTORY_TTL_MS, onError);
    this.#approvals = new Cached(db, "approvals", () => client.approvals(known()), APPROVALS_TTL_MS, onError);
    this.#pastApprovals = new Cached(db, "past", () => client.approvalsSince(since()), HISTORY_TTL_MS, onError);
    this.#today = today;
  }

  /** Possibly a few minutes old. Good enough to look at, not to act on. */
  async view(): Promise<{ snapshot: Snapshot; fetchedAt: string; stale: boolean }> {
    const [gear, approvals] = await Promise.all([this.#gear.get(), this.#approvals.get()]);
    return {
      snapshot: new Snapshot(gear.data, approvals.data),
      fetchedAt: new Date(Math.min(gear.at, approvals.at)).toISOString(),
      stale: gear.stale || approvals.stale,
    };
  }

  /** Like `view`, but with the approvals that have already ended this season. */
  async viewSeason(): Promise<Snapshot> {
    const [{ snapshot }, past] = await Promise.all([this.view(), this.#pastApprovals.get()]);
    const today = this.#today();
    // The others could have been changed or deleted since that list was fetched.
    const ended = past.data.filter((a) => a.endDate < today);
    const current = snapshot.approvals.filter((a) => a.endDate >= today);
    return new Snapshot(snapshot.gear, { approvals: [...ended, ...current], complete: snapshot.complete });
  }

  /** Gear that's no longer in use. */
  async retired(): Promise<GearItem[]> {
    return toGearItems((await this.#retired.get()).data, new Map());
  }

  /** Straight from the gear DB. Use this before changing anything there. */
  async fresh(): Promise<Snapshot> {
    const [gear, approvals] = await Promise.all([this.#gear.fresh(), this.#approvals.fresh()]);
    return new Snapshot(gear, approvals);
  }

  clear(): void {
    this.#gear.clear();
    this.#approvals.clear();
  }

  async report(): Promise<GearReportDto> {
    return gearReport((await this.view()).snapshot.gear);
  }
}

async function loadGear(client: GeardbClient, options: { retired: boolean }): Promise<GeardbItem[]> {
  const types = (await client.gearTypes()).filter((t) => classify(t) !== null);
  if (types.length === 0) throw new UpstreamError("geardb", "No ski gear types found");
  return (await Promise.all(types.map((t) => client.gearOfType(t, options)))).flat();
}
