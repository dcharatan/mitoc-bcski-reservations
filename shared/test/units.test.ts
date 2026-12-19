import { describe, expect, it } from "vitest";
import {
  checkBootSize,
  checkHeight,
  checkWeight,
  formatWeekend,
  parseHeightCm,
  parseMondo,
  parseWeightKg,
  seasonOf,
  isDuringWinterSchool,
  upcomingWeekends,
  utilization,
  weekendHold,
} from "../src/index.ts";

describe("height", () => {
  it.each([
    [`5'10"`, 177.8],
    [`5'10`, 177.8],
    ["5’10”", 177.8],
    ["5′ 10″", 177.8],
    ["5'10''", 177.8],
    ["5 ft 10 in", 177.8],
    ["5ft10", 177.8],
    ["5 feet 10 inches", 177.8],
    ["5 feet and 10 inches", 177.8],
    ["5 Ft. 10 In.", 177.8],
    [`5'10.5"`, 179.07],
    ["6ft", 182.88],
    ["6'", 182.88],
    ["70 in", 177.8],
    [`70"`, 177.8],
    ["70 inches", 177.8],
    ["70", 177.8],
    ["178cm", 178],
    ["178 CM", 178],
    ["178", 178],
    ["178.5 centimeters", 178.5],
    ["1.78 m", 178],
    ["1,78 m", 178],
    ["1.78", 178],
    ["1m78", 178],
    ["1 m 78 cm", 178],
    ["1780 mm", 178],
  ])("parses %s", (text, cm) => expect(parseHeightCm(text)).toBeCloseTo(cm, 1));

  it.each(["", "tall", "5.10", "5", "5'13\"", "30", "178 kg", "5'10\" or so", "-178", "5 10"])("rejects %j", (text) =>
    expect(parseHeightCm(text)).toBeNull(),
  );

  it("guards against implausible values", () => {
    expect(checkHeight("17.8 cm").error).toMatch(/doesn't look right/);
    expect(checkHeight("3 m").error).toMatch(/doesn't look right/);
    expect(checkHeight("9'").error).toMatch(/doesn't look right/);
    expect(checkHeight("5'10").value).toBe(177.8);
  });
});

describe("weight", () => {
  it.each([
    ["160 lbs", 72.57],
    ["160lb", 72.57],
    ["160 pounds", 72.57],
    ["160#", 72.57],
    ["72 kg", 72],
    ["72.5kgs", 72.5],
    ["72,5 kg", 72.5],
    ["72 kilos", 72],
    ["11 st 6 lb", 72.57],
    ["11 stone 6", 72.57],
    ["11st", 69.85],
  ])("parses %s", (text, kg) => expect(parseWeightKg(text)).toBeCloseTo(kg, 1));

  it.each(["", "160", "heavy", "72 cm", "11 st 15 lb"])("rejects %j", (text) => expect(parseWeightKg(text)).toBeNull());

  it("asks for a unit rather than guessing", () => expect(checkWeight("90").error).toMatch(/unit/));
  it("guards against implausible values", () => {
    expect(checkWeight("5 kg").error).toMatch(/doesn't look right/);
    expect(checkWeight("900 lb").error).toMatch(/doesn't look right/);
  });
});

describe("boot size", () => {
  it.each([
    ["26.5", 26.5],
    ["26,5", 26.5],
    ["27", 27],
    ["mondo 27.5", 27.5],
    ["27.5 MP", 27.5],
    ["265", 26.5],
    ["265mm", 26.5],
    ["26.5 cm", 26.5],
  ])("parses %s", (text, size) => expect(parseMondo(text)).toBe(size));

  it("guards the range", () => {
    expect(checkBootSize("20").value).toBe(20);
    expect(checkBootSize("32").value).toBe(32);
    for (const bad of ["19.5", "32.5", "42", "9", "", "US M 42", "EU 20"]) {
      expect(checkBootSize(bad).error).toBeTruthy();
    }
  });

  it("takes bare numbers as Mondo, and never as a shoe size", () => {
    expect(checkBootSize("28")).toEqual({ value: 28, shoe: null });
    expect(checkBootSize("10.5").error).toContain("For a shoe size, write it like");
  });

  it.each([
    ["US M 9", 27, "US M 9"],
    ["us mens 8.5", 26.5, "US M 8.5"],
    ["Men’s 10", 28, "US M 10"],
    ["10.5M", 28.5, "US M 10.5"],
    ["size 9 1/2 mens", 27.5, "US M 9.5"],
    ["US W 9.5", 26.5, "US W 9.5"],
    ["8½ women's", 25.5, "US W 8.5"],
    ["U.S. women 7", 24, "US W 7"],
    ["W8", 25, "US W 8"],
    ["UK 7.5", 26.5, "UK 7.5"],
    ["men's UK 9", 28, "UK 9"],
    ["EU 42", 27, "EU 42"],
    ["45,5 eur", 29.5, "EU 45.5"],
    ["EU38.5", 24.5, "EU 38.5"],
  ])("converts %s", (text, value, shoe) => expect(checkBootSize(text)).toEqual({ value, shoe }));

  it("asks instead of guessing between men's and women's", () => {
    expect(checkBootSize("US 9").error).toMatch(/men's or women's/);
  });

  it.each(["US 9 UK 8", "EU US 9", "M W 9", "youth 4", "9 or 10 US M", "big"])("doesn't accept %j", (text) =>
    expect(checkBootSize(text).error).toBeTruthy(),
  );
});

describe("weekends", () => {
  it("labels the Winter School ones", () => {
    expect(formatWeekend("2027-01-02")).toBe("Jan 2–3, 2027");
    expect(formatWeekend("2027-01-09")).toBe("Jan 9–10, 2027 (Winter School Week 1)");
    expect(formatWeekend("2027-01-16")).toBe("Jan 16–17, 2027 (Winter School Week 2)");
    expect(formatWeekend("2027-01-23")).toBe("Jan 23–24, 2027 (Winter School Week 3)");
    expect(formatWeekend("2027-01-30")).toBe("Jan 30–31, 2027 (Winter School Week 4)");
    expect(formatWeekend("2027-02-06")).toBe("Feb 6–7, 2027");
  });

  it("copes with weekends that span two months or years", () => {
    expect(formatWeekend("2026-01-31")).toBe("Jan 31 – Feb 1, 2026");
    expect(formatWeekend("2022-01-01")).toBe("Jan 1–2, 2022");
    expect(formatWeekend("2033-12-31")).toBe("Dec 31 – Jan 1, 2034");
  });
});

describe("seasons", () => {
  it("runs from December 13 to May 1", () => {
    expect(seasonOf("2026-12-19")).toEqual({ start: "2026-12-13", end: "2027-05-01" });
    expect(seasonOf("2027-01-01")).toEqual({ start: "2026-12-13", end: "2027-05-01" });
    // Nothing is left of the season on its last day, or in between seasons.
    expect(seasonOf("2027-05-01")).toEqual({ start: "2027-12-13", end: "2028-05-01" });
    expect(seasonOf("2027-08-01")).toEqual({ start: "2027-12-13", end: "2028-05-01" });
  });
});

describe("utilization", () => {
  const item = (kind: "ski" | "boot" | "skins", id: string | null, quantity = 1) => ({ kind, id, label: "", quantity });
  const reservation = (start: string, end: string, items: ReturnType<typeof item>[]) => ({
    ...{ id: 1, renter: "", requestId: null, note: null },
    ...{ start, end, items },
  });
  const calendar = {
    ...{ start: "2026-12-13", end: "2027-05-01", complete: true },
    totals: { ski: 10, splitboard: 0, boot: 10 },
    reservations: [
      reservation("2027-01-07", "2027-01-12", [item("ski", "AS-1"), item("skins", "SK-1"), item("boot", "AB-1")]),
      reservation("2027-01-12", "2027-01-19", [item("ski", "AS-1"), item("ski", null, 3)]),
    ],
  };

  it("counts each item once a day, on the first and last day too", () => {
    expect(utilization(calendar, "2027-01-06", ["ski", "boot"]).reserved).toBe(0);
    expect(utilization(calendar, "2027-01-07", ["ski", "boot"])).toEqual({ reserved: 2, total: 20, share: 0.1 });
    // AS-1 is returned and goes out again that day.
    expect(utilization(calendar, "2027-01-12", ["ski"])).toEqual({ reserved: 4, total: 10, share: 0.4 });
    expect(utilization(calendar, "2027-01-20", ["ski"]).reserved).toBe(0);
  });

  it("copes with there being no gear", () => expect(utilization(calendar, "2027-01-07", ["splitboard"]).share).toBe(0));
});

describe("Winter School", () => {
  const isDuring = (start: string, end = start) => isDuringWinterSchool({ start, end });

  it("runs from its first Saturday to its last Sunday", () => {
    expect(isDuring("2027-01-08")).toBe(false);
    expect(isDuring("2027-01-09")).toBe(true);
    expect(isDuring("2027-01-20")).toBe(true);
    expect(isDuring("2027-01-31")).toBe(true);
    expect(isDuring("2027-02-01")).toBe(false);
    expect(isDuring("2026-12-28", "2027-02-10")).toBe(true);
  });

  it("covers exactly the weekends that are labelled", () => {
    for (const saturday of upcomingWeekends("2026-12-19")) {
      expect(isDuringWinterSchool(weekendHold(saturday)), saturday).toBe(formatWeekend(saturday).includes("Winter"));
    }
  });
});
