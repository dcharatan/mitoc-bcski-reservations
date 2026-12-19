import { overlaps, type DateRange } from "./dates.ts";

export type GearKind = "ski" | "splitboard" | "boot";

export interface Reservation extends DateRange {
  /** Held by the person looking at it. Nobody else's name is ever exposed. */
  mine: boolean;
}

export interface GearItem {
  id: string;
  kind: GearKind;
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

export const KIND_LABEL: Record<GearKind, string> = {
  ski: "Skis",
  splitboard: "Splitboard",
  boot: "Ski boots",
};

/** Boots within half a size are worth considering. */
export const BOOT_TOLERANCE = 0.5;

export function formatSize(item: Pick<GearItem, "kind" | "size" | "lengthCm" | "mondo">): string {
  if (item.kind === "boot") return item.mondo !== null ? `Mondo ${item.mondo}` : item.size || "Size unknown";
  return item.lengthCm !== null ? `${item.lengthCm} cm` : item.size || "Length unknown";
}
