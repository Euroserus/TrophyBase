import { DatabaseSync } from "node:sqlite";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Clock, foldKey, parentsFor, tournamentStandings, drawPools, roundRobin, bracket, type Doc, type Match, type TbEvent } from "../src/index.ts";
import { CompStore, type Row, type Sql } from "../src/server/index.ts";

function memorySql(): Sql {
  const db = new DatabaseSync(":memory:");
  return {
    all: (q, ...p) => db.prepare(q).all(...p) as Row[],
    transaction(fn) {
      db.exec("BEGIN");
      try {
        const out = fn();
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

const newStore = () => {
  const s = new CompStore(memorySql());
  s.init("comp1", "TEST");
  return s;
};

/** Judges marking a few cells while drifting in and out of contact, with badly set clocks. */
const history = fc.array(
  fc.record({
    who: fc.integer({ min: 0, max: 3 }),
    key: fc.constantFrom("a/t1/c1", "a/t1/c2", "a/t2/c1"),
    v: fc.integer({ min: 0, max: 3 }),
    hears: fc.boolean(),
  }),
  { maxLength: 40 },
);

function play(steps: { who: number; key: string; v: number; hears: boolean }[]): TbEvent[] {
  const all: TbEvent[] = [];
  const seen: TbEvent[][] = [[], [], [], []];
  const clocks = [0, -86_400_000, 3_600_000, 7].map((skew, i) => {
    let t = 1_700_000_000_000 + skew;
    return new Clock(`node00000${i}`, () => ++t);
  });
  for (const s of steps) {
    if (s.hears) seen[s.who] = [...all];
    const mine = seen[s.who]!;
    for (const e of mine) clocks[s.who]!.observe(e.hlc);
    const doc = foldKey("score", s.key, mine.filter((e) => e.key === s.key)) ?? undefined;
    const e: TbEvent = {
      hlc: clocks[s.who]!.next(),
      entity: "score",
      key: s.key,
      data: { v: s.v },
      parents: parentsFor(doc),
      actor: `j${s.who}`,
      device: `d${s.who}`,
      at: 0,
    };
    mine.push(e);
    all.push(e);
  }
  return all;
}

const shuffled = (events: TbEvent[], seed: number) =>
  [...events].map((e, i) => ({ e, k: Math.sin(seed + i * 7919) })).sort((a, b) => a.k - b.k).map((x) => x.e);
const view = (s: CompStore) =>
  s.docsOf("score").sort((a, b) => a.key.localeCompare(b.key));

describe("convergence", () => {
  it("every copy agrees, whatever order marks arrive in and however often they are resent", () => {
    fc.assert(
      fc.property(history, fc.integer(), (steps, seed) => {
        const events = play(steps);
        const a = newStore();
        const b = newStore();
        for (const e of events) a.append(e);
        for (const e of [...shuffled(events, seed), ...events.slice(0, 5)]) b.append(e);
        expect(view(b)).toEqual(view(a));
      }),
      { numRuns: 150 },
    );
  });

  it("an edit made knowing about a mark always beats it, even from a phone a day slow", () => {
    fc.assert(
      fc.property(history, (steps) => {
        const events = play(steps);
        for (const e of events) for (const p of e.parents) expect(p < e.hlc).toBe(true);
      }),
    );
  });

  it("never silently drops a disagreeing mark", () => {
    fc.assert(
      fc.property(history, (steps) => {
        const events = play(steps);
        for (const key of new Set(events.map((e) => e.key))) {
          const mine = events.filter((e) => e.key === key);
          const doc = foldKey("score", key, mine)!;
          const known = new Set([doc.hlc, ...(doc.same ?? []), ...(doc.alts ?? []).map((a) => a.hlc)]);
          const replaced = new Set(mine.flatMap((e) => e.parents));
          for (const e of mine) expect(known.has(e.hlc) || replaced.has(e.hlc)).toBe(true);
        }
      }),
    );
  });

  it("settling a conflict clears it everywhere", () => {
    const [x, y] = [new Clock("phoneaaa"), new Clock("phonebbb")];
    const base = { entity: "score" as const, key: "a/t/c", device: "", at: 0 };
    const e1 = { ...base, hlc: x.next(), data: { v: 1 }, parents: [], actor: "x" };
    const e2 = { ...base, hlc: y.next(), data: { v: 2 }, parents: [], actor: "y" };
    const clash = foldKey("score", "a/t/c", [e1, e2])!;
    expect(clash.alts).toHaveLength(1);
    x.observe(clash.hlc);
    const fix = { ...base, hlc: x.next(), data: { v: 1 }, parents: parentsFor(clash as Doc, true), actor: "x" };
    expect(foldKey("score", "a/t/c", [e2, fix, e1])).toMatchObject({ data: { v: 1 } });
    expect(foldKey("score", "a/t/c", [e2, fix, e1])!.alts).toBeUndefined();
  });

  it("two nodes that replicate end up identical, through paging", () => {
    const cloud = newStore();
    const hub = newStore();
    const clock = new Clock("filler0000");
    for (let i = 0; i < 2300; i++) {
      const e: TbEvent = { hlc: clock.next(), entity: "score", key: `a/t${i % 900}/c`, data: { v: i }, parents: [], actor: "j", device: "", at: 0 };
      (i % 2 ? cloud : hub).append(e);
    }
    let cursor = "";
    let queue = hub.allEvents();
    for (let more = true; more || queue.length; ) {
      const answer = cloud.replicate(cursor, queue.splice(0, 500));
      for (const e of answer.events) hub.append(e);
      ({ cursor, more } = answer);
    }
    expect(view(hub)).toEqual(view(cloud));
    expect(hub.allEvents()).toHaveLength(2300);
  });

  it("asks for everything again after the server is restored from an old copy", () => {
    const s = newStore();
    s.write("member", "j1", { name: "J", username: "j", role: "scorer", active: true }, "j1");
    const first = s.sync("j1", "", [])!;
    expect(s.sync("j1", first.cursor, [])).toMatchObject({ reset: false, resend: false, docs: [] });
    const [epoch, scope] = first.cursor.split(".");
    expect(s.sync("j1", `${epoch}.${scope}.999`, [])).toMatchObject({ reset: true, resend: true });
    expect(newStore().replicate("other.5", [])).toMatchObject({ resend: true });
  });
});

describe("fixtures", () => {
  it("keeps teams from one group in different pools", () => {
    const teams = ["a", "a", "a", "b", "b", "c", "d", "e"].map((group, i) => ({ id: `t${i}`, group }));
    const pools = drawPools(teams, 4);
    expect(pools.map((p) => p.length)).toEqual([2, 2, 2, 2]);
    for (const p of pools) expect(new Set(p.map((id) => teams.find((t) => t.id === id)!.group)).size).toBe(2);
  });

  it("plays every pair once without double-booking a round", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 13 }), (n) => {
        const ids = Array.from({ length: n }, (_, i) => `t${i}`);
        const rounds = roundRobin(ids);
        const pairs = new Set(rounds.flat().map((p) => [...p].sort().join()));
        expect(pairs.size).toBe((n * (n - 1)) / 2);
        for (const r of rounds) expect(new Set(r.flat()).size).toBe(r.length * 2);
      }),
    );
  });

  it("seeds a bracket so the top two can only meet in the final", () => {
    expect(bracket(["1", "2", "3", "4"])).toEqual([["1", "4"], ["2", "3"]]);
    expect(bracket(["1", "2", "3", "4", "5"])).toEqual([["1", null], ["4", "5"], ["2", null], ["3", null]]);
  });

  it("orders knockout exits by how far they got", () => {
    const m = (round: number, a: string, b: string, result: "a" | "b"): Match => ({ stage: "knockout", round, order: 1, a, b, result });
    const s = tournamentStandings(
      { win: 1, draw: 0, loss: 0 },
      [m(2, "a", "d", "a"), m(2, "b", "c", "a"), m(1, "a", "b", "b"), m(0, "c", "d", "b")],
      new Set(["a", "b", "c", "d"]),
    );
    expect(s.finished).toBe(true);
    expect(s.rows.map((r) => [r.teamId, r.place])).toEqual([["b", 1], ["a", 2], ["d", 3], ["c", 4]]);
  });
});
