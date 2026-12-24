import { describe, expect, it } from "vitest";
import {
  buildState,
  computeResults,
  rank,
  type Activity,
  type Doc,
  type Entity,
  type Match,
  type Scoring,
  type Trophy,
} from "../src/index.ts";

let n = 0;
const doc = (entity: Entity, key: string, data: unknown): Doc => ({
  entity,
  key,
  data,
  hlc: `${String(++n).padStart(13, "0")}-0000-testnode`,
  actor: "me",
  at: 0,
});
const team = (id: string, divisionId?: string, extra = {}) =>
  doc("team", id, { number: id.slice(1), name: id, status: "active", divisionId, ...extra });
const activity = (id: string, scoring: Scoring, extra: Partial<Activity> = {}) =>
  doc("activity", id, { number: id, name: id, order: 1, status: "open", scoring, ...extra });
const trophy = (id: string, extra: Partial<Trophy> = {}) =>
  doc("trophy", id, {
    name: id,
    order: 1,
    mode: "sum",
    sources: [{ type: "all" }],
    penalties: true,
    places: 3,
    ...extra,
  });
const score = (a: string, t: string, c: string, v: number, judge?: string) =>
  doc("score", [a, t, c, judge].filter(Boolean).join("/"), { v });
const run = (...docs: Doc[]) => computeResults(buildState(docs));
const points = (r: ReturnType<typeof run>, a: string) =>
  Object.fromEntries([...r.activities.get(a)!.rows.values()].map((x) => [x.teamId, x.points]));
const standing = (r: ReturnType<typeof run>, i = 0) => r.trophies[i]!.rows.map((x) => [x.teamId, x.total, x.place]);

const marks: Scoring = {
  kind: "criteria",
  criteria: [
    { id: "c1", name: "Lashings", kind: "points", max: 5 },
    { id: "c2", name: "On time", kind: "check", max: 2 },
    { id: "c3", name: "Poles", kind: "count", max: 6, each: 1 },
    { id: "c4", name: "No faults", kind: "deduct", max: 10, each: 2 },
  ],
};

describe("criteria", () => {
  it("adds up each kind of criterion", () => {
    const r = run(
      team("t1"),
      activity("a", marks),
      score("a", "t1", "c1", 4),
      score("a", "t1", "c2", 1),
      score("a", "t1", "c3", 9),
      score("a", "t1", "c4", 3),
    );
    expect(r.activities.get("a")!.max).toBe(23);
    expect(points(r, "a")).toEqual({ t1: 4 + 2 + 6 + 4 });
    expect(r.activities.get("a")!.rows.get("t1")!.progress).toBe("complete");
  });

  it("warns about impossible marks and never counts more than the maximum", () => {
    const r = run(team("t1"), activity("a", marks), score("a", "t1", "c1", 50));
    const row = r.activities.get("a")!.rows.get("t1")!;
    expect(row.points).toBe(5);
    expect(row.warnings).toEqual(["Lashings: 50 is more than 5"]);
    expect(row.progress).toBe("partial");
  });

  it("treats blanks on a handed-in sheet as zero", () => {
    const r = run(team("t1"), activity("a", marks), score("a", "t1", "c1", 3), doc("sheet", "a/t1", { status: "done" }));
    expect(r.activities.get("a")!.rows.get("t1")).toMatchObject({ progress: "complete", points: 3 });
  });

  it("averages a panel", () => {
    const r = run(
      team("t1"),
      activity("a", marks, { panel: true }),
      score("a", "t1", "c1", 4, "ann"),
      score("a", "t1", "c1", 5, "bob"),
    );
    expect(points(r, "a")).toEqual({ t1: 4.5 });
  });

  it("scales to the activity's worth, rounds, then takes off penalties", () => {
    const r = run(
      team("t1"),
      activity("a", marks, { worth: 100, round: "up" }),
      score("a", "t1", "c1", 5),
      doc("sheet", "a/t1", { status: "done", penalty: 2 }),
    );
    expect(points(r, "a")).toEqual({ t1: Math.ceil((5 / 23) * 100) - 2 });
  });

  it("prefers a total typed from paper", () => {
    const r = run(team("t1"), activity("a", marks), score("a", "t1", "c1", 1), doc("sheet", "a/t1", { status: "done", total: 20 }));
    expect(points(r, "a")).toEqual({ t1: 20 });
  });
});

describe("measured and placed activities", () => {
  const catapult: Scoring = {
    kind: "measure",
    unit: "number",
    unitLabel: "m",
    better: "high",
    attempts: 3,
    take: "best",
    award: { kind: "places", table: [15, 10, 5], finished: 1, attempted: 0 },
  };
  it("ranks the best attempt and shares places on a tie", () => {
    const r = run(
      ...["t1", "t2", "t3", "t4"].map((t) => team(t)),
      activity("a", catapult),
      score("a", "t1", "a1", 10),
      score("a", "t1", "a2", 25),
      score("a", "t2", "a1", 25),
      score("a", "t3", "a1", 12),
      doc("sheet", "a/t4", { status: "done", outcome: "dnf" }),
    );
    expect(points(r, "a")).toEqual({ t1: 15, t2: 15, t3: 5, t4: 0 });
    expect([...r.activities.get("a")!.rows.values()].map((x) => x.place)).toEqual([1, 1, 3, null]);
  });

  it("ranks seniors and juniors separately when asked", () => {
    const r = run(
      doc("division", "sr", { name: "Senior", order: 1 }),
      doc("division", "jr", { name: "Junior", order: 2 }),
      team("t1", "sr"),
      team("t2", "sr"),
      team("t3", "jr"),
      activity("a", catapult, { rankWithin: "division" }),
      score("a", "t1", "a1", 30),
      score("a", "t2", "a1", 20),
      score("a", "t3", "a1", 5),
    );
    expect(points(r, "a")).toEqual({ t1: 15, t2: 10, t3: 15 });
  });

  it("gives points by time band, by share and by raw count", () => {
    const measure = (award: Extract<Scoring, { kind: "measure" }>["award"]): Scoring => ({
      kind: "measure",
      unit: "time",
      better: "low",
      attempts: 1,
      take: "best",
      award,
    });
    const teams = [team("t1"), team("t2"), team("t3")];
    const times = (a: string) => [score(a, "t1", "a1", 60), score(a, "t2", "a1", 90), score(a, "t3", "a1", 120)];
    const bands = [
      { limit: 100, points: 5 },
      { limit: 60, points: 10 },
    ];
    expect(points(run(...teams, activity("a", measure({ kind: "bands", bands, beyond: 1 })), ...times("a")), "a")).toEqual({ t1: 10, t2: 5, t3: 1 });
    expect(points(run(...teams, activity("a", measure({ kind: "linear", max: 10, min: 0 })), ...times("a")), "a")).toEqual({ t1: 10, t2: 5, t3: 0 });
    expect(points(run(...teams, activity("a", measure({ kind: "raw", factor: 0.1, max: 10 })), ...times("a")), "a")).toEqual({ t1: 6, t2: 9, t3: 10 });
  });

  it("scores a race from places the judge writes down", () => {
    const race: Scoring = { kind: "placing", award: { kind: "places", table: [10, 8, 6, 5, 4], finished: 2, attempted: 1 } };
    const r = run(
      ...["t1", "t2", "t3", "t4"].map((t) => team(t)),
      activity("a", race),
      score("a", "t1", "place", 1),
      score("a", "t2", "place", 9),
      doc("sheet", "a/t3", { status: "done", outcome: "dnf" }),
      doc("sheet", "a/t4", { status: "done", outcome: "dns" }),
    );
    expect(points(r, "a")).toEqual({ t1: 10, t2: 2, t3: 1, t4: 0 });
  });
});

describe("tournaments", () => {
  const cup: Scoring = { kind: "tournament", win: 3, draw: 1, loss: 0, table: [15, 10, 5] };
  const match = (id: string, m: Partial<Match>) => doc("match", `a/${id}`, { stage: "pool", order: 1, ...m });
  const teams = ["t1", "t2", "t3"].map((t) => team(t));

  it("holds back placement bonuses until every match is decided", () => {
    const played = [match("1", { a: "t1", b: "t2", sa: 2, sb: 1 }), match("2", { a: "t2", b: "t3", sa: 1, sb: 1 })];
    const open = run(...teams, activity("a", cup), ...played, match("3", { a: "t3", b: "t1" }));
    expect(points(open, "a")).toEqual({ t1: 3, t2: 1, t3: 1 });
    const shut = run(...teams, activity("a", cup), ...played, match("3", { a: "t3", b: "t1", forfeit: "a" }));
    expect(points(shut, "a")).toEqual({ t1: 6 + 15, t2: 1 + 5, t3: 1 + 10 });
    expect(shut.activities.get("a")!.max).toBe(2 * 3 + 15);
  });

  it("lets the final decide the winner whatever happened in the pools", () => {
    const r = run(
      ...teams,
      activity("a", cup),
      match("1", { a: "t1", b: "t2", result: "a" }),
      match("2", { a: "t1", b: "t3", result: "a" }),
      match("3", { a: "t2", b: "t3", result: "a" }),
      match("f", { stage: "knockout", round: 1, a: "t1", b: "t2", result: "b" }),
    );
    expect([...r.activities.get("a")!.rows.values()].map((x) => [x.teamId, x.place])).toEqual([
      ["t1", 2],
      ["t2", 1],
      ["t3", 3],
    ]);
  });
});

describe("trophies", () => {
  const ten: Scoring = { kind: "criteria", criteria: [{ id: "c", name: "Mark", kind: "points", max: 10 }] };

  it("ranks 1,1,3 or 1,1,2 as the competition prefers", () => {
    const by = (a: number, b: number) => b - a;
    expect(rank([9, 9, 7], by).map((x) => x.place)).toEqual([1, 1, 3]);
    expect(rank([9, 9, 7], by, "dense").map((x) => x.place)).toEqual([1, 1, 2]);
  });

  it("settles ties with tie-breakers, then shares the place", () => {
    const base = [
      ...["t1", "t2", "t3"].map((t) => team(t)),
      activity("a", ten),
      activity("b", ten),
      score("a", "t1", "c", 5),
      score("b", "t1", "c", 5),
      score("a", "t2", "c", 4),
      score("b", "t2", "c", 6),
      score("a", "t3", "c", 5),
      score("b", "t3", "c", 5),
    ];
    expect(standing(run(...base, trophy("x")))).toEqual([["t1", 10, 1], ["t2", 10, 1], ["t3", 10, 1]]);
    const broken = run(...base, trophy("x", { tieBreakers: [{ type: "activity", id: "b" }] }));
    expect(standing(broken)).toEqual([["t2", 10, 1], ["t1", 10, 2], ["t3", 10, 2]]);
    expect(broken.trophies[0]!.rows.map((x) => [x.tied, x.tieBroken])).toEqual([[false, true], [true, false], [true, false]]);
  });

  it("weights sections as percentages", () => {
    const r = run(
      team("t1"),
      doc("section", "s", { name: "STAs", order: 1 }),
      activity("a", ten, { sectionId: "s" }),
      activity("b", ten),
      score("a", "t1", "c", 5),
      score("b", "t1", "c", 10),
      trophy("x", { mode: "weighted", sources: [{ type: "section", id: "s", weight: 80 }, { type: "activity", id: "b", weight: 20 }] }),
    );
    expect(r.trophies[0]!.rows[0]!.total).toBe(60);
    expect(r.trophies[0]!.max).toBe(100);
  });

  it("counts an activity once even when two sources include it", () => {
    const r = run(team("t1"), activity("a", ten), score("a", "t1", "c", 7), trophy("x", { sources: [{ type: "all" }, { type: "activity", id: "a" }] }));
    expect(r.trophies[0]).toMatchObject({ max: 10, rows: [{ total: 7 }] });
  });

  it("scales up for excused activities, lists missing ones and takes off penalties", () => {
    const r = run(
      team("t1"),
      team("t2"),
      activity("a", ten),
      activity("b", ten),
      activity("hidden", ten, { status: "draft" }),
      score("a", "t1", "c", 8),
      doc("sheet", "b/t1", { status: "done", outcome: "excused" }),
      score("a", "t2", "c", 8),
      doc("penalty", "p", { teamId: "t2", points: 3, reason: "Late vehicle" }),
      trophy("x"),
    );
    expect(standing(r)).toEqual([["t1", 16, 1], ["t2", 5, 2]]);
    expect(r.trophies[0]!.rows.map((x) => x.missing)).toEqual([[], ["b"]]);
  });

  it("only ranks active teams of the trophy's division", () => {
    const r = run(team("t1", "sr"), team("t2", "jr"), team("t3", "sr", { status: "withdrawn" }), activity("a", ten), trophy("x", { divisionId: "sr" }));
    expect(r.trophies[0]!.rows.map((x) => x.teamId)).toEqual(["t1"]);
  });
});
