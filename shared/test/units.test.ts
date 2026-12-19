import { describe, expect, it } from "vitest";
import { checkHeight, checkMondo, checkWeight, parseHeightCm, parseMondo, parseWeightKg } from "../src/index.ts";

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
    expect(checkMondo("20").value).toBe(20);
    expect(checkMondo("32").value).toBe(32);
    for (const bad of ["19.5", "32.5", "42", "9", "US 9", "", "12 m"]) expect(checkMondo(bad).error).toBeTruthy();
  });
});
