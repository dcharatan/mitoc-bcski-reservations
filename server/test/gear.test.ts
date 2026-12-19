import { describe, expect, it } from "vitest";
import { classify, parseBootSize, parseLengthCm, skisForSkins } from "../src/gear.ts";

describe("reading gear DB fields", () => {
  it.each([
    ["162 cm", "", 162],
    ["162cm", "", 162],
    ["162", "Helio 88", 162],
    ["", "Voile Hyper V6 169cm", 169],
    ["", "Voile V6 98mm, 176", 176],
    ["M", "Split 154 cm", 154],
    ["", "K2 Wayback 80", null],
    ["", "2019 model", null],
    // Real ones.
    ["169", "Fischer Transalp 82", 169],
    ["157 cm", "Atomic Vantage 85 skis with Tyrolia Adrenalin bindings", 157],
    ["", "Voile Spartan Splitboard 158cm", 158],
    ["149cm", "Voile Revelator 149", 149],
  ])("length from %j / %j", (size, spec, expected) => expect(parseLengthCm(size, spec)).toBe(expected));

  it.each([
    ["26.5", "", 26.5],
    ["26", "", 26],
    ["Mondo 27.5", "", 27.5],
    ["26-26.5", "", 26.5],
    ["265", "", 26.5],
    ["", "Scarpa Maestrale 28.5", 28.5],
    ["M", "Scarpa Gea", null],
    ["24.5", "Fischer My Ranger Free 110", 24.5],
    ["30.5", "BD green + yellow", 30.5],
  ])("boot size from %j / %j", (size, spec, expected) => expect(parseBootSize(size, spec)).toBe(expected));

  it("finds the skis that skins are for", () => {
    const from = (specification: string | null) => skisForSkins({ specification });
    expect(from("For AS-20-01.")).toEqual(["AS-20-01"]);
    expect(from("for as-20-01 and AS-20-02")).toHaveLength(2);
    expect(from("For XC skis")).toEqual([]);
    // Real ones that don't follow the scheme.
    expect(from("RESTRICTED GEAR: BD orange, use with AS-15-03")).toEqual([]);
    expect(from(null)).toEqual([]);
  });

  it("tells skins from sea kayaks, and splitboards from skis", () => {
    expect(classify({ shorthand: "SK", typeName: "Ski Skins" })).toBe("skins");
    expect(classify({ shorthand: "SK", typeName: "Sea Kayak" })).toBeNull();
    expect(classify({ shorthand: "AS", typeName: "Splitboard" })).toBe("splitboard");
    expect(classify({ shorthand: "AS", typeName: "Alpine Touring Skis (Tech Bindings)" })).toBe("ski");
  });
});
