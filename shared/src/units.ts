/** Parsing of free-form measurements. Every parser returns null when it isn't sure. */

export const HEIGHT_CM = { min: 120, max: 230 } as const;
export const WEIGHT_KG = { min: 30, max: 200 } as const;
export const MONDO = { min: 20, max: 32 } as const;

const CM_PER_INCH = 2.54;
const KG_PER_LB = 0.45359237;
const LB_PER_STONE = 14;

const NUM = String.raw`(\d+(?:\.\d+)?)`;

function clean(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      // Curly quotes and primes, as typed by phones.
      .replace(/[’‘′`´]/g, "'")
      .replace(/[”“″]|''/g, '"')
      // Decimal commas: "1,78 m".
      .replace(/(\d),(\d)/g, "$1.$2")
      .replace(/\s+/g, " ")
      .replace(/\.$/, "")
  );
}

function match(text: string, pattern: string): number[] | null {
  const m = new RegExp(`^${pattern}$`).exec(text);
  return m ? m.slice(1).map((g) => (g === undefined ? 0 : Number(g))) : null;
}

const FT = String.raw`\s*(?:'|ft\.?|foot|feet)\s*`;
const IN = String.raw`\s*(?:"|in\.?|inch|inches)`;

/** Parse a height to centimeters, without checking that it is plausible. */
export function parseHeightCm(text: string): number | null {
  const t = clean(text);
  let m: number[] | null;

  // 5'10", 5'10, 5 ft 10 in, 5 feet, 5' 10.5"
  if ((m = match(t, `${NUM}${FT}(?:(?:and )?${NUM}(?:${IN})?)?`))) {
    const [feet, inches] = m as [number, number];
    return inches < 12 ? (feet * 12 + inches) * CM_PER_INCH : null;
  }
  if ((m = match(t, `${NUM}${IN}`))) return m[0]! * CM_PER_INCH;
  if ((m = match(t, String.raw`${NUM}\s*(?:cm|cms|centimeters?|centimetres?)`))) return m[0]!;
  // 1m78, 1 m 78 cm
  if ((m = match(t, String.raw`(\d)\s*m\s*(\d{2})\s*(?:cm)?`))) return m[0]! * 100 + m[1]!;
  if ((m = match(t, String.raw`${NUM}\s*(?:m|meters?|metres?)`))) return m[0]! * 100;
  if ((m = match(t, String.raw`${NUM}\s*mm`))) return m[0]! / 10;

  // No unit: only accept ranges that can't be confused with one another.
  if ((m = match(t, NUM))) {
    const n = m[0]!;
    if (n >= 100 && n <= 260) return n;
    if (n >= 48 && n <= 90) return n * CM_PER_INCH;
    if (n >= 1.2 && n <= 2.5) return n * 100;
  }
  return null;
}

/** Parse a weight to kilograms, without checking that it is plausible. */
export function parseWeightKg(text: string): number | null {
  const t = clean(text);
  const lb = String.raw`\s*(?:lbs?\.?|pounds?|#)`;
  let m: number[] | null;

  if ((m = match(t, String.raw`${NUM}\s*(?:kgs?\.?|kilos?|kilograms?|kilogrammes?)`))) return m[0]!;
  if ((m = match(t, `${NUM}${lb}`))) return m[0]! * KG_PER_LB;
  // 11 st 6 lb, 11 stone 6, 11 stone
  if ((m = match(t, String.raw`${NUM}\s*(?:st\.?|stones?)\s*(?:(?:and )?${NUM}(?:${lb})?)?`))) {
    const [stone, pounds] = m as [number, number];
    return pounds < LB_PER_STONE ? (stone * LB_PER_STONE + pounds) * KG_PER_LB : null;
  }
  // A bare number is ambiguous: 90 could be either kg or lb.
  return null;
}

/** Parse a mondopoint boot size (foot length in cm). Accepts mm, e.g. "265". */
export function parseMondo(text: string): number | null {
  const t = clean(text)
    .replace(/^(?:mondo(?:point)?|mp)\s*/, "")
    .replace(/\s*(?:mondo(?:point)?|mp|cm)$/, "");
  const m = match(t, String.raw`${NUM}\s*(?:mm)?`);
  if (!m) return null;
  const n = m[0]!;
  return n >= 200 && n <= 320 ? n / 10 : n;
}

type ShoeSystem = "US M" | "US W" | "UK" | "EU";

export interface ShoeSize {
  system: ShoeSystem;
  size: number;
}

/**
 * Usual conversions from shoe size to foot length. Brands differ by about half a
 * size, EU sizes most of all.
 */
const SHOE_TO_MONDO: Record<ShoeSystem, (size: number) => number> = {
  "US M": (n) => n + 18,
  "US W": (n) => n + 17,
  UK: (n) => n + 19,
  EU: (n) => n / 1.5 - 1,
};

const SHOE_WORDS: Record<string, "US" | "UK" | "EU" | "M" | "W" | ""> = {
  ...Object.fromEntries(["us", "usa"].map((w) => [w, "US"])),
  ...Object.fromEntries(["uk", "gb"].map((w) => [w, "UK"])),
  ...Object.fromEntries(["eu", "eur", "euro", "european"].map((w) => [w, "EU"])),
  ...Object.fromEntries(["m", "men", "mens", "man", "mans", "male"].map((w) => [w, "M"])),
  ...Object.fromEntries(["w", "women", "womens", "woman", "womans", "wmns", "f", "female"].map((w) => [w, "W"])),
  ...Object.fromEntries(["size", "shoe", "shoes"].map((w) => [w, ""])),
};

/**
 * Parse a shoe size that says what system it's in, in any order: "US M 9",
 * "women's 8.5", "43 EU". Sizes for men or women are taken to be US ones.
 * "US" alone is ambiguous, so that gives "men-or-women".
 */
export function parseShoeSize(text: string): ShoeSize | "men-or-women" | null {
  const t = clean(text)
    .replace(/\s*(?:½|1\/2)/, ".5")
    .replace(/(?<=[a-z])[.']/g, "");
  const numbers = t.match(/\d+(?:\.\d+)?/g);
  if (numbers?.length !== 1) return null;
  const words = t
    .replace(numbers[0]!, " ")
    .split(/[\s,()/-]+/)
    .filter(Boolean);
  const meanings = new Set<string>();
  for (const word of words) {
    if (!Object.hasOwn(SHOE_WORDS, word)) return null;
    meanings.add(SHOE_WORDS[word]!);
  }
  const systems = (["US", "UK", "EU"] as const).filter((system) => meanings.has(system));
  const sexes = (["M", "W"] as const).filter((sex) => meanings.has(sex));
  if (systems.length > 1 || sexes.length > 1 || systems.length + sexes.length === 0) return null;
  const size = Number(numbers[0]);
  const [system = "US"] = systems;
  if (system !== "US") return { system, size };
  return sexes[0] ? { system: `US ${sexes[0]}`, size } : "men-or-women";
}

type Parsed = { value: number; error?: undefined } | { value?: undefined; error: string };

const round1 = (n: number) => Math.round(n * 10) / 10;

export function checkHeight(text: string): Parsed {
  if (!text.trim()) return { error: "Enter a height." };
  const cm = parseHeightCm(text);
  if (cm === null) return { error: "Couldn't read that height. Try 5'10\", 70 in, 178 cm or 1.78 m." };
  if (cm < HEIGHT_CM.min || cm > HEIGHT_CM.max) {
    return { error: `That's ${Math.round(cm)} cm, which doesn't look right. Check the units.` };
  }
  return { value: round1(cm) };
}

export function checkWeight(text: string): Parsed {
  if (!text.trim()) return { error: "Enter a weight." };
  const kg = parseWeightKg(text);
  if (kg === null) {
    return {
      error: /^\s*\d+([.,]\d+)?\s*$/.test(text)
        ? "Add a unit, like 160 lb or 72 kg."
        : "Couldn't read that weight. Try 160 lb, 72 kg or 11 st 6 lb.",
    };
  }
  if (kg < WEIGHT_KG.min || kg > WEIGHT_KG.max) {
    return { error: `That's ${Math.round(kg)} kg, which doesn't look right. Check the units.` };
  }
  return { value: round1(kg) };
}

const SHOE_EXAMPLES = "US M 9, US W 8.5, UK 8 or EU 42";

/** A bare number is a Mondo size. `shoe` is set if it was converted from a shoe size. */
export function checkBootSize(
  text: string,
): { value: number; shoe: string | null; error?: undefined } | { value?: undefined; shoe?: undefined; error: string } {
  if (!text.trim()) return { error: "Enter a boot size." };
  const mondo = parseMondo(text);
  if (mondo !== null) {
    return mondo >= MONDO.min && mondo <= MONDO.max
      ? { value: round1(mondo), shoe: null }
      : {
          error: `Mondo sizes run from ${MONDO.min} to ${MONDO.max}. For a shoe size, write it like ${SHOE_EXAMPLES}.`,
        };
  }
  const shoe = parseShoeSize(text);
  if (shoe === null) return { error: `Couldn't read that size. Try 26.5 for Mondo, or ${SHOE_EXAMPLES}.` };
  if (shoe === "men-or-women") return { error: "Is that a men's or women's size? Write it like US M 9 or US W 8.5." };
  const label = `${shoe.system} ${shoe.size}`;
  const value = Math.round(SHOE_TO_MONDO[shoe.system](shoe.size) * 2) / 2;
  if (value < MONDO.min || value > MONDO.max) {
    return { error: `${label} would be Mondo ${value}, which doesn't look right. Check the size.` };
  }
  return { value, shoe: label };
}

export function formatHeight(cm: number): string {
  const inches = Math.round(cm / CM_PER_INCH);
  return `${Math.round(cm)} cm (${Math.floor(inches / 12)}'${inches % 12}")`;
}

export function formatWeight(kg: number): string {
  return `${Math.round(kg)} kg (${Math.round(kg / KG_PER_LB)} lb)`;
}
