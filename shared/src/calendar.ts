import type { GearKind } from "./gear.ts";

/** A reservation in the gear DB, whether it was made here or by hand. */
export interface CalendarReservation {
  /** The approval's ID in the gear DB. */
  id: number;
  start: string;
  end: string;
  renter: string;
  /** The request it came from, or null if somebody entered it in the gear DB directly. */
  requestId: number | null;
  note: string | null;
  items: CalendarItem[];
}

export interface CalendarItem {
  kind: GearKind | "skins";
  /** Null when the approval is for any item of a type. */
  id: string | null;
  label: string;
  quantity: number;
}

export interface CalendarDto {
  start: string;
  end: string;
  /** How much gear of each kind can be rented. */
  totals: Record<GearKind, number>;
  reservations: CalendarReservation[];
  /** False if the gear DB left out some approvals. */
  complete: boolean;
}

/** How many items are reserved on a day, out of how many. Skins go with skis, so they don't count. */
export function utilization(
  { totals, reservations }: CalendarDto,
  day: string,
  kinds: readonly GearKind[],
): { reserved: number; total: number; share: number } {
  const ids = new Set<string>();
  let unspecified = 0;
  for (const r of reservations) {
    if (r.start > day || r.end < day) continue;
    for (const item of r.items) {
      if (!(kinds as readonly string[]).includes(item.kind)) continue;
      if (item.id === null) unspecified += item.quantity;
      else ids.add(item.id);
    }
  }
  const reserved = ids.size + unspecified;
  const total = kinds.reduce((sum, kind) => sum + totals[kind], 0);
  return { reserved, total, share: total === 0 ? 0 : Math.min(1, reserved / total) };
}
