import { overlaps, type DateRange } from "./dates.ts";

/** What people can request. */
export type GearKind = "ski" | "splitboard" | "boot";
/** What the gear list shows. Skins go out with the skis they're cut for. */
export type ItemKind = GearKind | "skins";

export interface Reservation extends DateRange {
  /** Held by the person looking at it. Nobody else's name is ever exposed. */
  mine: boolean;
}

export interface GearItem {
  id: string;
  kind: ItemKind;
  /** Only usable gear can be reserved. */
  condition: "usable" | "broken" | "retired";
  typeName: string;
  model: string;
  /** Size exactly as the gear DB has it. */
  size: string;
  lengthCm: number | null;
  mondo: number | null;
  picture: string | null;
  /** In dollars. */
  deposit: number | null;
  checkedOut: boolean;
  reservations: Reservation[];
}

export type Availability = "available" | "reserved" | "reserved-by-you" | "checked-out";

/** Availability over a period. `today` matters because nobody knows when checked-out gear will be back. */
export function availability(item: GearItem, period: DateRange, today: string): Availability {
  const held = item.reservations.filter((r) => overlaps(r, period));
  if (held.some((r) => !r.mine)) return "reserved";
  if (held.length > 0) return "reserved-by-you";
  if (item.checkedOut && period.start <= today) return "checked-out";
  return "available";
}

export const KIND_LABEL: Record<ItemKind, string> = {
  ski: "Skis",
  splitboard: "Splitboard",
  boot: "Ski boots",
  skins: "Skins",
};

/** Frame bindings are much heavier than tech bindings. The gear DB says which in the type's name. */
export const hasFrameBindings = (item: Pick<GearItem, "kind" | "typeName">): boolean =>
  item.kind === "ski" && /frame/i.test(item.typeName);

/** Boots within half a size are worth considering. */
export const BOOT_TOLERANCE = 0.5;

/**
 * The length to aim for, as a share of the renter's height. Skis usually reach somewhere between the chin (87%) and the
 * top of the head; boards are shorter. MITOC's website says shoulder to chin for skis, but that leaves tall people on
 * skis that are far too short. The request form shows the resulting range instead.
 */
const LENGTH_RATIO = { ski: 0.93, splitboard: 0.85 } as const;
/** How far from that length still fits, as a share of height: about 7 cm for most people. */
const LENGTH_SPREAD = 0.04;

export type BoardKind = keyof typeof LENGTH_RATIO;

/** The length to aim for, and the range of lengths that fit, for somebody this tall. */
export function fittingLengths(heightCm: number, kind: BoardKind): { target: number; min: number; max: number } {
  const target = heightCm * LENGTH_RATIO[kind];
  const spread = heightCm * LENGTH_SPREAD;
  return { target, min: Math.round(target - spread), max: Math.round(target + spread) };
}

const byCloseness =
  <T>(value: (item: T) => number | null, target: number) =>
  (a: T, b: T) =>
    Math.abs((value(a) ?? Infinity) - target) - Math.abs((value(b) ?? Infinity) - target);

type Sized = Pick<GearItem, "id" | "kind" | "lengthCm" | "mondo">;

/** Skis or boards whose length is known, closest to the length to aim for first. */
export function byLengthFit<T extends Sized>(items: readonly T[], heightCm: number, kind: BoardKind): T[] {
  const { target } = fittingLengths(heightCm, kind);
  return items.filter((i) => i.kind === kind && i.lengthCm !== null).sort(byCloseness((i) => i.lengthCm, target));
}

/** Skis or boards that fit somebody this tall, best first. */
export function fittingBoards<T extends Sized>(items: readonly T[], heightCm: number, kind: BoardKind): T[] {
  const { min, max } = fittingLengths(heightCm, kind);
  return byLengthFit(items, heightCm, kind).filter((i) => i.lengthCm! >= min && i.lengthCm! <= max);
}

/** Boots within half a size, closest first. */
export function fittingBoots<T extends Sized>(items: readonly T[], mondo: number): T[] {
  return items
    .filter((i) => i.kind === "boot" && i.mondo !== null && Math.abs(i.mondo - mondo) <= BOOT_TOLERANCE)
    .sort(byCloseness((i) => i.mondo, mondo));
}

export function formatSize(item: Pick<GearItem, "kind" | "size" | "lengthCm" | "mondo">): string {
  if (item.kind === "boot") return item.mondo !== null ? `Mondo ${item.mondo}` : item.size || "Size unknown";
  return item.lengthCm !== null ? `${item.lengthCm} cm` : item.size || "Length unknown";
}
