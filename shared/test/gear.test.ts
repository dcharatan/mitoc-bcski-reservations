import { describe, expect, it } from "vitest";
import {
  byLengthFit,
  fittingBoards,
  fittingBoots,
  fittingLengths,
  hasFrameBindings,
  type GearItem,
} from "../src/index.ts";

const item = (id: string, kind: GearItem["kind"], size: { lengthCm?: number; mondo?: number }) => ({
  id,
  kind,
  lengthCm: size.lengthCm ?? null,
  mondo: size.mondo ?? null,
});
const skis = [148, 155, 157, 162, 165, 169, 173, 176].map((lengthCm) => item(`S${lengthCm}`, "ski", { lengthCm }));
const ids = (items: { id: string }[]) => items.map((i) => i.id);

describe("frame bindings", () => {
  it("are recognized from the gear DB's type name", () => {
    expect(hasFrameBindings({ kind: "ski", typeName: "Alpine Touring Skis (Frame Bindings)" })).toBe(true);
    expect(hasFrameBindings({ kind: "ski", typeName: "Alpine Touring Skis (Tech Bindings)" })).toBe(false);
    expect(hasFrameBindings({ kind: "splitboard", typeName: "Splitboard" })).toBe(false);
  });
});

describe("fitting gear to the renter", () => {
  it.each([
    [157.5, "ski", 140, 153],
    [177.8, "ski", 158, 172],
    [198.1, "ski", 176, 192],
    [177.8, "splitboard", 144, 158],
  ] as const)("recommends lengths for somebody %s cm tall on a %s", (height, kind, min, max) => {
    expect(fittingLengths(height, kind)).toMatchObject({ min, max });
  });

  it("recommends skis in that range, best first", () => {
    expect(ids(fittingBoards(skis, 177.8, "ski"))).toEqual(["S165", "S162", "S169"]);
    expect(ids(fittingBoards(skis, 198.1, "ski"))).toEqual(["S176"]);
    expect(ids(fittingBoards(skis, 177.8, "splitboard"))).toEqual([]);
  });

  it("orders every ski with a known length by fit, for the admins", () => {
    const unknown = item("S?", "ski", {});
    expect(ids(byLengthFit([unknown, ...skis], 177.8, "ski")).slice(0, 4)).toEqual(["S165", "S162", "S169", "S173"]);
    expect(ids(byLengthFit([unknown], 177.8, "ski"))).toEqual([]);
  });

  it("recommends boots within half a size, closest first", () => {
    const boots = [25, 25.5, 26, 26.5, 27, 27.5].map((mondo) => item(`B${mondo}`, "boot", { mondo }));
    expect(ids(fittingBoots([...boots, item("S170", "ski", { lengthCm: 170 })], 26.5))).toEqual([
      "B26.5",
      "B26",
      "B27",
    ]);
  });
});
