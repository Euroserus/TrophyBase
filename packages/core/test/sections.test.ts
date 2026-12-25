import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { freeColour, SECTION_COLOURS, sectionColour, sectionIcon, sectionOfTrophy } from "../src/index.ts";

test("sections take the colours in turn until somebody chooses", () => {
  expect(sectionColour({ order: 1 })).toBe("blue");
  expect(sectionColour({ order: SECTION_COLOURS.length + 2 })).toBe("orange");
  expect(sectionColour({ order: 1, colour: "plum" })).toBe("plum");
  expect(sectionColour({ order: 2, colour: "from a newer version" })).toBe("orange");
  expect(freeColour([{ order: 1 }, { order: 2, colour: "teal" }])).toBe("orange");
});

test("a section's name decides its icon until somebody chooses", () => {
  expect(["Bases", "Night bases", "Campsite", "STAs", "Cooking", "Construction", "Something else"].map((name) => sectionIcon({ name }))).toEqual(["compass", "moon", "tent", "craft", "cooking", "hammer", "flag"]);
  expect(sectionIcon({ name: "Bases", icon: "tree" })).toBe("tree");
});

test("a trophy belongs to a section only when everything in it does", () => {
  const state = { sections: [{ id: "s1", name: "Bases", order: 1 }], activities: [{ id: "a1", sectionId: "s1" }, { id: "a2", sectionId: null }] } as never;
  const of = (...sources: object[]) => sectionOfTrophy(state, { sources } as never)?.id;
  expect(of({ type: "section", id: "s1" }, { type: "activity", id: "a1" })).toBe("s1");
  expect(of({ type: "section", id: "s1" }, { type: "activity", id: "a2" })).toBeUndefined();
  expect(of({ type: "all" })).toBeUndefined();
});

test("every colour can be read on a panel and on its own tint, in both themes", () => {
  const css = readFileSync(new URL("../../../apps/web/src/styles.css", import.meta.url), "utf8");
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const light = (c: number[]) => c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i]!, 0);
  const contrast = (a: number[], b: number[]) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  for (const name of SECTION_COLOURS) {
    const found = [...css.matchAll(new RegExp(`--tone-${name}: (#[0-9a-f]{6})`, "g"))].map((m) => rgb(m[1]!));
    expect(found.length, name).toBe(3); // light, dark, prize-giving
    for (const [tone, panel] of [[found[0]!, rgb("#ffffff")], [found[1]!, rgb("#1b1523")]] as const) {
      const tint = tone.map((v, i) => v * 0.15 + panel[i]! * 0.85);
      expect(contrast(tone, panel), `${name} on a panel`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tone, tint), `${name} on its tint`).toBeGreaterThanOrEqual(3.9);
    }
  }
  expect(contrast(rgb("#26093f"), rgb("#cc99ff"))).toBeGreaterThan(7);
  expect(contrast(rgb("#4a2570"), rgb("#cc99ff"))).toBeGreaterThan(4.5);
  expect(contrast(rgb("#6a2c9e"), rgb("#f5f3f8"))).toBeGreaterThan(4.5);
});
