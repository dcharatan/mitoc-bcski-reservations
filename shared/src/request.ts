import {
  addDays,
  daysBetween,
  isIsoDate,
  MAX_RANGE_DAYS,
  overlaps,
  upcomingWeekends,
  weekendHold,
  type DateRange,
} from "./dates.ts";
import type { GearItem, GearKind } from "./gear.ts";
import { checkBootSize, checkHeight, checkWeight } from "./units.ts";

export type Equipment = "ski" | "splitboard";
export type Gender = "M" | "F" | "X";
export type ForWhom = "self" | "other";
export type Period = "weekend" | "range";
export const REQUEST_STATUSES = ["requested", "info_required", "approved", "denied", "cancelled"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const STATUS_LABEL: Record<RequestStatus, string> = {
  requested: "Requested",
  info_required: "Further information required",
  approved: "Approved",
  denied: "Denied",
  cancelled: "Cancelled",
};

/** Statuses that count towards the limit of one rental at a time. */
export const ACTIVE_STATUSES: readonly RequestStatus[] = ["requested", "info_required", "approved"];

export const GENDER_LABEL: Record<Gender, string> = { M: "M", F: "F", X: "Prefer not to say" };

export const TEXT_MAX = 2000;
export const NAME_MAX = 100;
export const RANKING_MAX = 20;
export const LENGTH_CM = { min: 100, max: 220 } as const;

/** The part of the form that can be saved for next time. Measurements are kept as typed. */
export interface ProfileInput {
  equipment: Equipment | null;
  height: string;
  weight: string;
  gender: Gender | null;
  bootSize: string;
  experience: string;
  bootPref: "any" | "ranked" | null;
  bootRanking: string[];
  skiPref: "any" | "length" | "ranked" | null;
  lengthMin: number | null;
  lengthMax: number | null;
  skiRanking: string[];
}

export interface TripInput {
  forWhom: ForWhom | null;
  renterName: string;
  wantsSkis: boolean;
  wantsBoots: boolean;
  period: Period;
  weekend: string;
  startDate: string;
  endDate: string;
  destination: string;
}

export interface RequestInput extends TripInput, ProfileInput {}

export interface RequestDetails {
  forWhom: ForWhom;
  renterName: string | null;
  equipment: Equipment;
  /** For splitboard requests, `skis` stands for the board. */
  items: { skis: boolean; boots: boolean };
  period: Period;
  /** The days the renter asked for. */
  trip: DateRange;
  /** The days the gear is set aside, including pickup and return. */
  hold: DateRange;
  destination: string;
  heightCm: number;
  weightKg: number;
  gender: Gender;
  /** Mondo. */
  bootSize: number | null;
  /** The shoe size that `bootSize` was converted from, if that's what they gave us. */
  shoeSize?: string | null;
  experience: string;
  bootPref: { mode: "any" } | { mode: "ranked"; ranking: string[] } | null;
  skiPref:
    { mode: "any" } | { mode: "length"; min: number; max: number } | { mode: "ranked"; ranking: string[] } | null;
}

export type FieldErrors = Partial<Record<keyof RequestInput | "affirmations" | "form", string>>;

export interface ActiveRequest {
  id: number;
  hold: DateRange;
}

export interface ValidationContext {
  today: string;
  inventory: readonly Pick<GearItem, "id" | "kind">[];
  /** The user's other active requests. */
  active: readonly ActiveRequest[];
}

export function emptyProfile(): ProfileInput {
  return {
    equipment: null,
    height: "",
    weight: "",
    gender: null,
    bootSize: "",
    experience: "",
    bootPref: null,
    bootRanking: [],
    skiPref: null,
    lengthMin: null,
    lengthMax: null,
    skiRanking: [],
  };
}

export function emptyTrip(): TripInput {
  return {
    forWhom: "self",
    renterName: "",
    wantsSkis: true,
    wantsBoots: true,
    period: "weekend",
    weekend: "",
    startDate: "",
    endDate: "",
    destination: "",
  };
}

/** The days the gear would be set aside, if the dates entered so far are usable. */
export function holdFor(input: Pick<TripInput, "period" | "weekend" | "startDate" | "endDate">): DateRange | null {
  if (input.period === "weekend") return isIsoDate(input.weekend) ? weekendHold(input.weekend) : null;
  if (!isIsoDate(input.startDate) || !isIsoDate(input.endDate) || input.endDate < input.startDate) return null;
  return { start: input.startDate, end: input.endDate };
}

/**
 * What the renter agrees to each time they ask for gear. These are never saved, so they agree again every time, and
 * agreeing to a return date only counts for that date.
 */
export interface Affirmations {
  uphillOnly: boolean;
  reportDamage: boolean;
  noAvalancheTerrain: boolean;
  /** The last day of the rental, as it was when they agreed to return the gear by then. */
  returnBy: string | null;
  ownRisk: boolean;
}

export function noAffirmations(): Affirmations {
  return { uphillOnly: false, reportDamage: false, noAvalancheTerrain: false, returnBy: null, ownRisk: false };
}

/** The date that agreeing to return the gear refers to, or "" before the dates are chosen. */
export const returnByDate = (hold: DateRange | null): string => hold?.end ?? "";

export function checkAffirmations(affirmations: Affirmations, hold: DateRange | null): string | null {
  const { uphillOnly, reportDamage, noAvalancheTerrain, returnBy, ownRisk } = affirmations;
  const all = uphillOnly && reportDamage && noAvalancheTerrain && returnBy === returnByDate(hold) && ownRisk;
  return all ? null : "Check each box to continue.";
}

/**
 * MITOC lets each member rent one set of ski gear at a time (https://mitoc.mit.edu/rentals),
 * whether it's for themselves or for somebody else.
 */
export function findConflict(hold: DateRange, active: readonly ActiveRequest[]): ActiveRequest | undefined {
  return active.find((r) => overlaps(r.hold, hold));
}

function checkRanking(ranking: string[], kind: GearKind, inventory: ValidationContext["inventory"]): string | null {
  if (ranking.length === 0) return "Add at least one item.";
  if (ranking.length > RANKING_MAX) return `Pick at most ${RANKING_MAX} items.`;
  if (new Set(ranking).size !== ranking.length) return "Each item can only be listed once.";
  const known = new Set(inventory.filter((g) => g.kind === kind).map((g) => g.id));
  const missing = ranking.filter((id) => !known.has(id));
  return missing.length > 0 ? `No longer available: ${missing.join(", ")}. Remove to continue.` : null;
}

export type ValidationResult = { ok: true; details: RequestDetails } | { ok: false; errors: FieldErrors };

/** The single source of truth for what makes a valid request. Runs in the browser and on the server. */
export function validateRequest(input: RequestInput, ctx: ValidationContext): ValidationResult {
  const errors: FieldErrors = {};
  const isSki = input.equipment === "ski";
  const items = isSki ? { skis: input.wantsSkis, boots: input.wantsBoots } : { skis: true, boots: false };

  // Trip
  if (!input.forWhom) errors.forWhom = "Choose who this is for.";
  const renterName = input.renterName.trim();
  if (input.forWhom === "other") {
    if (!renterName) errors.renterName = "Enter the person's name.";
    else if (renterName.length > NAME_MAX) errors.renterName = "That name is too long.";
  }
  if (!input.equipment) errors.equipment = "Choose skis or a splitboard.";
  if (isSki && !items.skis && !items.boots) errors.wantsSkis = "Choose skis, boots or both.";

  let trip: DateRange | null = null;
  if (input.period === "weekend") {
    if (!input.weekend) errors.weekend = "Choose a weekend.";
    else if (!upcomingWeekends(ctx.today).includes(input.weekend)) errors.weekend = "That weekend can't be booked.";
    else trip = { start: input.weekend, end: addDays(input.weekend, 1) };
  } else {
    const { startDate, endDate } = input;
    if (!isIsoDate(startDate)) errors.startDate = "Choose a start date.";
    else if (startDate < ctx.today) errors.startDate = "The start date is in the past.";
    else if (daysBetween(ctx.today, startDate) > 366) errors.startDate = "That's more than a year away.";
    if (!isIsoDate(endDate)) errors.endDate = "Choose an end date.";
    else if (!errors.startDate && endDate < startDate) errors.endDate = "The end date is before the start date.";
    else if (!errors.startDate && daysBetween(startDate, endDate) >= MAX_RANGE_DAYS) {
      errors.endDate = `Rentals are limited to ${MAX_RANGE_DAYS / 7} weeks.`;
    }
    if (!errors.startDate && !errors.endDate) trip = { start: startDate, end: endDate };
  }
  const hold = trip && holdFor(input);
  if (hold && findConflict(hold, ctx.active)) {
    errors[input.period === "weekend" ? "weekend" : "startDate"] =
      "You already have a request that overlaps these dates. Each member can only rent one set of gear at a time.";
  }

  const destination = input.destination.trim();
  if (!destination) errors.destination = "Tell us where you plan to use the gear.";
  else if (destination.length > TEXT_MAX) errors.destination = "Please shorten this.";

  // Profile
  const height = checkHeight(input.height);
  if (height.error) errors.height = height.error;
  const weight = checkWeight(input.weight);
  if (weight.error) errors.weight = weight.error;
  if (!input.gender) errors.gender = "Choose an option.";

  const boot = isSki ? checkBootSize(input.bootSize) : null;
  if (boot?.error) errors.bootSize = boot.error;

  const experience = input.experience.trim();
  if (!experience) errors.experience = "Describe your experience.";
  else if (experience.length > TEXT_MAX) errors.experience = "Please shorten this.";

  let bootPref: RequestDetails["bootPref"] = null;
  if (items.boots) {
    if (input.bootPref === "any") bootPref = { mode: "any" };
    else if (input.bootPref === "ranked") {
      const error = checkRanking(input.bootRanking, "boot", ctx.inventory);
      if (error) errors.bootRanking = error;
      bootPref = { mode: "ranked", ranking: input.bootRanking };
    } else errors.bootPref = "Choose an option.";
  }

  let skiPref: RequestDetails["skiPref"] = null;
  if (items.skis && input.equipment) {
    if (input.skiPref === "any") skiPref = { mode: "any" };
    else if (input.skiPref === "length") {
      const { lengthMin: min, lengthMax: max } = input;
      if (min === null || max === null) errors.lengthMin = "Choose a minimum and a maximum.";
      else if (min < LENGTH_CM.min || max > LENGTH_CM.max) errors.lengthMin = "Those lengths are out of range.";
      else if (min > max) errors.lengthMin = "The minimum is longer than the maximum.";
      else skiPref = { mode: "length", min, max };
    } else if (input.skiPref === "ranked") {
      const error = checkRanking(input.skiRanking, input.equipment, ctx.inventory);
      if (error) errors.skiRanking = error;
      skiPref = { mode: "ranked", ranking: input.skiRanking };
    } else errors.skiPref = "Choose an option.";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    details: {
      forWhom: input.forWhom!,
      renterName: input.forWhom === "other" ? renterName : null,
      equipment: input.equipment!,
      items,
      period: input.period,
      trip: trip!,
      hold: hold!,
      destination,
      heightCm: height.value!,
      weightKg: weight.value!,
      gender: input.gender!,
      bootSize: boot?.value ?? null,
      shoeSize: boot?.shoe ?? null,
      experience,
      bootPref,
      skiPref,
    },
  };
}

export function describeItems(details: Pick<RequestDetails, "equipment" | "items">): string {
  if (details.equipment === "splitboard") return "Splitboard";
  if (details.items.skis && details.items.boots) return "Skis and boots";
  return details.items.skis ? "Skis" : "Boots";
}

export function describeBootSize({ bootSize, shoeSize }: Pick<RequestDetails, "bootSize" | "shoeSize">): string | null {
  if (bootSize === null) return null;
  return `Mondo ${bootSize}${shoeSize ? ` (from ${shoeSize})` : ""}`;
}

export function describeSkiPref(pref: RequestDetails["skiPref"]): string | null {
  if (!pref) return null;
  if (pref.mode === "any") return "Anything that fits";
  if (pref.mode === "length") return `${pref.min}–${pref.max} cm`;
  return pref.ranking.map((id, i) => `${i + 1}. ${id}`).join(", ");
}

export function describeBootPref(pref: RequestDetails["bootPref"]): string | null {
  if (!pref) return null;
  return pref.mode === "any" ? "Anything that fits" : pref.ranking.map((id, i) => `${i + 1}. ${id}`).join(", ");
}
