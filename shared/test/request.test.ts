import { describe, expect, it } from "vitest";
import {
  emptyProfile,
  emptyTrip,
  overlaps,
  today,
  upcomingWeekends,
  validateRequest,
  weekendHold,
  type RequestInput,
  type ValidationContext,
} from "../src/index.ts";

const ctx: ValidationContext = {
  today: "2026-12-19",
  inventory: [
    { id: "AS-20-01", kind: "ski" },
    { id: "AS-20-02", kind: "ski" },
    { id: "AS-22-09", kind: "splitboard" },
    { id: "AB-20-01", kind: "boot" },
  ],
  active: [],
};

const valid: RequestInput = {
  ...emptyTrip(),
  ...emptyProfile(),
  equipment: "ski",
  weekend: "2027-01-09",
  destination: "Cardigan",
  height: "5'10",
  weight: "160 lb",
  gender: "X",
  bootSize: "26.5",
  experience: "Two seasons",
  bootPref: "any",
  skiPref: "any",
};

function errorsFor(change: Partial<RequestInput>, context: Partial<ValidationContext> = {}) {
  const result = validateRequest({ ...valid, ...change }, { ...ctx, ...context });
  return result.ok ? {} : result.errors;
}

describe("dates", () => {
  it("uses Boston's date", () => expect(today(new Date("2027-01-10T03:00:00Z"))).toBe("2027-01-09"));

  it("lists weekends through May 1", () => {
    const weekends = upcomingWeekends("2026-12-17");
    expect(weekends[0]).toBe("2026-12-19");
    expect(weekends.at(-1)).toBe("2027-05-01");
  });

  it("skips a weekend that has already started", () => {
    expect(upcomingWeekends("2026-12-19")[0]).toBe("2026-12-26");
    expect(upcomingWeekends("2026-12-20")[0]).toBe("2026-12-26");
  });

  it("rolls over to next year's May 1", () => expect(upcomingWeekends("2027-05-02").at(-1)).toBe("2028-04-29"));

  it("holds gear from Thursday to Tuesday, so back-to-back weekends don't collide", () => {
    expect(weekendHold("2027-01-09")).toEqual({ start: "2027-01-07", end: "2027-01-12" });
    expect(overlaps(weekendHold("2027-01-09"), weekendHold("2027-01-16"))).toBe(false);
  });
});

describe("validateRequest", () => {
  it("accepts a complete request", () => {
    const result = validateRequest(valid, ctx);
    expect(result.ok && result.details).toMatchObject({
      heightCm: 177.8,
      bootSize: 26.5,
      trip: { start: "2027-01-09", end: "2027-01-10" },
      hold: { start: "2027-01-07", end: "2027-01-12" },
    });
  });

  it("reports every problem at once", () => {
    const errors = errorsFor({ ...emptyTrip(), ...emptyProfile() });
    expect(Object.keys(errors).sort()).toEqual([
      "destination",
      "equipment",
      "experience",
      "gender",
      "height",
      "weekend",
      "weight",
    ]);
  });

  it("treats unparseable measurements as unanswered", () =>
    expect(errorsFor({ height: "tall", weight: "160", bootSize: "US 9" })).toEqual({
      height: expect.any(String),
      weight: expect.any(String),
      bootSize: expect.any(String),
    }));

  it("needs a name for another person", () => {
    expect(errorsFor({ forWhom: "other" })).toHaveProperty("renterName");
    expect(errorsFor({ forWhom: "other", renterName: "Sam" })).toEqual({});
  });

  it("needs skis or boots", () =>
    expect(errorsFor({ wantsSkis: false, wantsBoots: false })).toHaveProperty("wantsSkis"));

  it("only asks about what is being rented", () => {
    expect(errorsFor({ wantsBoots: false, bootPref: null })).toEqual({});
    expect(errorsFor({ wantsSkis: false, skiPref: null })).toEqual({});
    expect(errorsFor({ equipment: "splitboard", bootSize: "", bootPref: null })).toEqual({});
  });

  it("only allows upcoming Saturdays as weekends", () => {
    for (const weekend of ["2027-01-10", "2026-12-12", "2027-05-08", "nonsense"])
      expect(errorsFor({ weekend })).toHaveProperty("weekend");
  });

  it("checks date ranges", () => {
    const range = (startDate: string, endDate: string) => errorsFor({ period: "range", startDate, endDate });
    expect(range("2027-01-04", "2027-01-08")).toEqual({});
    expect(range("2026-12-18", "2027-01-08")).toHaveProperty("startDate");
    expect(range("2027-01-08", "2027-01-04")).toHaveProperty("endDate");
    expect(range("2027-01-04", "2027-06-04")).toHaveProperty("endDate");
    expect(range("2027-02-30", "2027-03-04")).toHaveProperty("startDate");
  });

  it("checks rankings against the inventory and the right kind of gear", () => {
    const rank = (skiRanking: string[]) => errorsFor({ skiPref: "ranked", skiRanking });
    expect(rank(["AS-20-02", "AS-20-01"])).toEqual({});
    for (const bad of [[], ["AS-20-01", "AS-20-01"], ["AS-99-99"], ["AB-20-01"], ["AS-22-09"]])
      expect(rank(bad)).toHaveProperty("skiRanking");
  });

  it("checks length ranges", () => {
    const length = (lengthMin: number | null, lengthMax: number | null) =>
      errorsFor({ skiPref: "length", lengthMin, lengthMax });
    expect(length(160, 170)).toEqual({});
    expect(length(170, 160)).toHaveProperty("lengthMin");
    expect(length(null, 160)).toHaveProperty("lengthMin");
    expect(length(10, 160)).toHaveProperty("lengthMin");
  });

  it("allows one request at a time, whoever it's for", () => {
    const active = [{ id: 1, hold: { start: "2027-01-07", end: "2027-01-12" } }];
    expect(errorsFor({}, { active })).toHaveProperty("weekend");
    expect(errorsFor({ forWhom: "other", renterName: "Sam" }, { active })).toHaveProperty("weekend");
    expect(errorsFor({ weekend: "2027-01-16" }, { active })).toEqual({});
    expect(errorsFor({ period: "range", startDate: "2027-01-12", endDate: "2027-01-13" }, { active })).toHaveProperty(
      "startDate",
    );
  });
});
