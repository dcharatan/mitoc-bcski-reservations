import type { GearItem, GearKind, GearReportDto, GearSummary } from "@bcski/shared";
import type { GeardbItem, GeardbType } from "./upstream/geardb.ts";

/**
 * Which part of our inventory a gear type belongs to. Prefixes alone aren't
 * enough: splitboards share AS- with skis, and SK- is both ski skins and sea kayaks.
 */
export function classify(type: Pick<GeardbType, "shorthand" | "typeName">): GearKind | "skins" | null {
  if (type.shorthand === "AB") return "boot";
  if (type.shorthand === "AS") return /splitboard/i.test(type.typeName) ? "splitboard" : "ski";
  if (type.shorthand === "SK" && /skin/i.test(type.typeName)) return "skins";
  return null;
}

type Flags = Pick<GeardbItem, "broken" | "missing" | "retired">;

/** Null for missing gear, which isn't shown to anybody. */
export function conditionOf({ broken, missing, retired }: Flags): GearItem["condition"] | null {
  if (retired) return "retired";
  if (missing) return null;
  return broken ? "broken" : "usable";
}

export const isUsable = (item: Flags) => conditionOf(item) === "usable";

/** Ski or board length. Prefers the size field, then falls back to the specification. */
export function parseLengthCm(size: string, specification: string): number | null {
  for (const pattern of [/(?<!\d)(1\d{2}|2[01]\d)\s*cm\b/i, /(?<![\d.])(1[2-9]\d|20\d)(?![\d.])/]) {
    for (const text of [size, specification]) {
      const found = pattern.exec(text)?.[1];
      if (found) return Number(found);
    }
  }
  return null;
}

/** Mondo size: "26.5", "Mondo 26", "265" (mm). For ranges like "26-26.5" the larger size is used. */
export function parseBootSize(size: string, specification: string): number | null {
  for (const text of [size, specification]) {
    const sizes = [...text.matchAll(/(?<![\d.,])(2\d|3[0-2])(?:[.,]([05]))?(?![\d]|[.,]\d)/g)].map((m) =>
      Number(`${m[1]}.${m[2] ?? 0}`),
    );
    if (sizes.length > 0) return Math.max(...sizes);
    const mm = /(?<!\d)(2\d[05]|3[01][05]|320)(?!\d)/.exec(text)?.[1];
    if (mm) return Number(mm) / 10;
  }
  return null;
}

/**
 * The skis a pair of skins is cut for, from a specification like "For AS-XX-XX.".
 * Descriptions don't count: some mention skis that the skins no longer belong to.
 */
export function skisForSkins({ specification }: Pick<GeardbItem, "specification">): string[] {
  if (!specification || !/^\s*for\b/i.test(specification)) return [];
  return [...new Set([...specification.matchAll(/\bAS-\d{2}-\d{2,3}\b/gi)].map((m) => m[0].toUpperCase()))];
}

export const summarize = (item: GeardbItem): GearSummary => ({
  id: item.id,
  model: item.specification?.trim() || item.type.typeName,
  size: item.size?.trim() ?? "",
});

/** Data problems in the gear DB that get in the way of reservations. */
export function gearReport(gear: readonly GeardbItem[]): GearReportDto {
  const ofKind = (...kinds: ReturnType<typeof classify>[]) => gear.filter((g) => kinds.includes(classify(g.type)));
  const skis = ofKind("ski", "splitboard");
  const skins = ofKind("skins");
  const known = new Set(skis.map((s) => s.id));
  const usable = skis
    .filter(isUsable)
    .map((ski) => ({ ski, skins: skins.filter((s) => skisForSkins(s).includes(ski.id)) }));

  return {
    skisWithoutSkins: usable.filter((s) => s.skins.length === 0).map((s) => summarize(s.ski)),
    skisWithUnusableSkins: usable
      .filter((s) => s.skins.length > 0 && !s.skins.some(isUsable))
      .map((s) => ({ ski: s.ski.id, skins: s.skins.map((skin) => skin.id) })),
    skisWithMultipleSkins: usable
      .map((s) => ({ ski: s.ski.id, skins: s.skins.filter(isUsable).map((skin) => skin.id) }))
      .filter((s) => s.skins.length > 1),
    skinsForUnknownSkis: skins
      .filter(isUsable)
      .map((s) => ({ skins: s.id, refersTo: skisForSkins(s).filter((id) => !known.has(id)) }))
      .filter((s) => s.refersTo.length > 0),
    unreadableSizes: [
      ...usable.map((s) => s.ski).filter((s) => parseLengthCm(s.size ?? "", s.specification ?? "") === null),
      ...ofKind("boot")
        .filter(isUsable)
        .filter((b) => parseBootSize(b.size ?? "", b.specification ?? "") === null),
    ].map(summarize),
  };
}
