import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { activityMax, buildState, computeResults, parseOutline, type Doc, type Entity } from "@trophybase/core";
import { TEMPLATES } from "../src/index.ts";

const doc = (entity: Entity, key: string, data: unknown): Doc => ({ entity, key, data, hlc: "", actor: "", at: 0 });
const load = (id: string) => buildState(TEMPLATES.find((t) => t.id === id)!.docs.map((d) => doc(d.entity, d.key, d.data)));
const total = (id: string) => load(id).activities.reduce((n, a) => n + activityMax(a), 0);

describe("built-in templates", () => {
  it("add up to the marks on the real score sheets", () => {
    expect(total("kon-tiki-raft")).toBe(590);
    for (const id of ["gordon-shield", "beaver-rose"]) {
      const old = oldResults(id).tests.map(([test, , max]) => [Number(test), max]);
      const ours = load(id).activities.map((a) => [Number(a.number), activityMax(a)]);
      expect(Object.fromEntries(ours)).toEqual(Object.fromEntries(old));
    }
  });

  it("only refer to sections, activities and divisions that exist", () => {
    for (const t of TEMPLATES) {
      const s = load(t.id);
      const ids = new Set([...s.sections, ...s.activities].map((x) => x.id));
      expect(ids.size).toBe(s.sections.length + s.activities.length);
      for (const trophy of s.trophies) {
        for (const src of [...trophy.sources, ...(trophy.tieBreakers ?? [])]) if (src.type !== "all") expect(ids).toContain(src.id);
        if (trophy.divisionId) expect(s.divisions.map((d) => d.id)).toContain(trophy.divisionId);
        if (trophy.mode === "weighted") expect(trophy.sources.reduce((n, x) => n + x.weight!, 0)).toBe(100);
      }
    }
  });

  it("read mark sheets pasted from other documents", () => {
    const o = parseOutline("## Camp\n12) Flagpole @08:30\n• Stable (3)\nLashings | 4 marks\nFlag up: 1 check\nnonsense");
    expect(o.activities[0]).toMatchObject({ number: "12", name: "Flagpole", opens: "08:30" });
    expect(o.activities[0]!.scoring).toMatchObject({ criteria: [{ name: "Stable", max: 3 }, { name: "Lashings", max: 4 }, { kind: "check" }] });
    expect(o.problems).toEqual([{ line: 6, text: "nonsense" }]);
  });
});

interface OldResults {
  tests: [id: string, weight: number, max: number, status: boolean][];
  trophies: { id: number; tests: string[] }[];
  marks: [test: string, team: string, mark: number, penalty: number][];
  positions: [trophy: number, team: string, mark: number, place: number][];
}

const oldResults = (name: string): OldResults =>
  JSON.parse(readFileSync(new URL(`./${name}-old-results.json`, import.meta.url), "utf8"));

describe("matches the Access system on real competitions", () => {
  for (const name of ["gordon-shield", "beaver-rose"]) {
    it(name, () => {
      const old = oldResults(name);
      const teams = [...new Set(old.marks.map((m) => m[1]))];
      const results = computeResults(
        buildState([
          ...teams.map((t) => doc("team", t, { number: t, name: t, status: "active" })),
          ...old.tests.map(([id, weight, max], i) =>
            doc("activity", id, {
              number: id,
              name: id,
              order: i,
              status: "open",
              worth: (max * weight) / 100,
              scoring: { kind: "criteria", criteria: [{ id: "c1", name: "Total", kind: "points", max }] },
            }),
          ),
          ...old.trophies.map((t) =>
            doc("trophy", String(t.id), {
              name: String(t.id),
              order: t.id,
              mode: "sum",
              penalties: true,
              places: 3,
              sources: t.tests.map((id) => ({ type: "activity", id })),
            }),
          ),
          ...old.marks.map(([test, team, total, penalty]) => doc("sheet", `${test}/${team}`, { status: "done", total, penalty })),
        ]),
      );
      const ours = results.trophies.flatMap((t) => t.rows.map((r) => [Number(t.trophy.id), r.teamId, r.total, r.place]));
      const sort = (rows: unknown[][]) => rows.map((r) => r.join(" ")).sort();
      expect(ours.length).toBeGreaterThan(50);
      expect(sort(ours)).toEqual(sort(old.positions));
    });
  }
});
