import { KIND_LABEL, overlaps, type DateRange, type GearItem, type GearKind, type GearReportDto } from "@bcski/shared";
import { UpstreamError } from "./errors.ts";
import { classify, gearReport, isUsable, parseBootSize, parseLengthCm, skisForSkins, summarize } from "./gear.ts";
import type { GeardbApproval, GeardbClient, GeardbItem } from "./upstream/geardb.ts";

const GEAR_TTL_MS = 5 * 60_000;
const APPROVALS_TTL_MS = 60_000;

/** Caches one upstream list, and keeps serving the last good copy if the site goes down. */
class Cached<T> {
  #value: { data: T; at: number } | null = null;
  #pending: Promise<T> | null = null;
  readonly #load: () => Promise<T>;
  readonly #ttl: number;
  readonly #onError: (error: unknown) => void;

  constructor(load: () => Promise<T>, ttl: number, onError: (error: unknown) => void) {
    this.#load = load;
    this.#ttl = ttl;
    this.#onError = onError;
  }

  fresh(): Promise<T> {
    this.#pending ??= this.#load()
      .then((data) => {
        this.#value = { data, at: Date.now() };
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
  }
}

export type SkinsProblem = "none-on-file" | "unavailable";

export interface SkinsMatch {
  ids: string[];
  problem: SkinsProblem | null;
}

/** A consistent view of the gear and who has it when. */
export class Snapshot {
  readonly gear: readonly GeardbItem[];
  readonly approvals: readonly GeardbApproval[];
  readonly #byId: Map<string, GeardbItem>;

  constructor(gear: readonly GeardbItem[], approvals: readonly GeardbApproval[]) {
    this.gear = gear;
    this.approvals = approvals;
    this.#byId = new Map(gear.map((g) => [g.id, g]));
  }

  item(id: string): GeardbItem | undefined {
    return this.#byId.get(id);
  }

  approval(id: number): GeardbApproval | undefined {
    return this.approvals.find((a) => a.id === id);
  }

  /** The ski gear in an approval, whether it's for a specific item or for any item of a type. */
  itemsOf(approval: GeardbApproval): { kind: NonNullable<ReturnType<typeof classify>>; label: string }[] {
    return approval.items.flatMap((entry) => {
      const item = entry.type === "specificItem" ? this.item(entry.item.gearItem.id) : undefined;
      const type = entry.type === "gearType" ? entry.item.gearType : item?.type;
      const kind = type && classify(type);
      return kind ? [{ kind, label: item?.id ?? type.typeName }] : [];
    });
  }

  /** Gear people can reserve. `myApprovals` marks the viewer's own reservations. */
  items(myApprovals: ReadonlySet<number> = new Set()): GearItem[] {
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

    const order: Record<GearKind, number> = { ski: 0, splitboard: 1, boot: 2 };
    return this.gear
      .flatMap((g): GearItem[] => {
        const kind = classify(g.type);
        if (kind === null || kind === "skins" || !isUsable(g)) return [];
        const { id, model, size } = summarize(g);
        const specification = g.specification ?? "";
        return [
          {
            id,
            kind,
            typeName: g.type.typeName,
            model,
            size,
            lengthCm: kind === "boot" ? null : parseLengthCm(size, specification),
            mondo: kind === "boot" ? parseBootSize(size, specification) : null,
            picture: g.picture ?? null,
            checkedOut: g.checkedOutTo != null,
            reservations: reservations.get(id) ?? [],
          },
        ];
      })
      .sort(
        (a, b) =>
          order[a.kind] - order[b.kind] ||
          (a.lengthCm ?? a.mondo ?? Infinity) - (b.lengthCm ?? b.mondo ?? Infinity) ||
          a.id.localeCompare(b.id),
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

export class Inventory {
  readonly #gear: Cached<GeardbItem[]>;
  readonly #approvals: Cached<GeardbApproval[]>;

  constructor(client: GeardbClient, onError: (error: unknown) => void) {
    this.#gear = new Cached(() => loadGear(client), GEAR_TTL_MS, onError);
    this.#approvals = new Cached(() => client.approvals(), APPROVALS_TTL_MS, onError);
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

  /** Straight from the gear DB. Use this before changing anything there. */
  async fresh(): Promise<Snapshot> {
    const [gear, approvals] = await Promise.all([this.#gear.fresh(), this.#approvals.fresh()]);
    return new Snapshot(gear, approvals);
  }

  freshApprovals(): Promise<GeardbApproval[]> {
    return this.#approvals.fresh();
  }

  clear(): void {
    this.#gear.clear();
    this.#approvals.clear();
  }

  async report(): Promise<GearReportDto> {
    return gearReport((await this.view()).snapshot.gear);
  }
}

async function loadGear(client: GeardbClient): Promise<GeardbItem[]> {
  const types = (await client.gearTypes()).filter((t) => classify(t) !== null);
  if (types.length === 0) throw new UpstreamError("geardb", "No ski gear types found");
  return (await Promise.all(types.map((t) => client.gearOfType(t)))).flat();
}
