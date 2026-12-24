import type { Id, Match, Scoring } from "./types.ts";

export interface Standing {
  teamId: Id;
  scheduled: number;
  decided: number;
  won: number;
  drawn: number;
  lost: number;
  scored: number;
  conceded: number;
  points: number;
  place: number | null;
}

type Tournament = Pick<Extract<Scoring, { kind: "tournament" }>, "win" | "draw" | "loss">;

/** Who won, from an explicit result, a no-show or the score. null while undecided. */
export function matchResult(m: Match): "a" | "b" | "draw" | null {
  if (m.forfeit) return m.forfeit === "a" ? "b" : "a";
  if (m.result) return m.result;
  if (m.sa == null || m.sb == null) return null;
  return m.sa > m.sb ? "a" : m.sb > m.sa ? "b" : "draw";
}

/** League table for one pool, or for everyone when `pool` is absent. */
export function poolTable(t: Tournament, matches: readonly Match[], teamIds: Iterable<Id>, pool?: string): Standing[] {
  const rows = new Map<Id, Standing>();
  for (const teamId of teamIds) {
    rows.set(teamId, {
      teamId,
      scheduled: 0,
      decided: 0,
      won: 0,
      drawn: 0,
      lost: 0,
      scored: 0,
      conceded: 0,
      points: 0,
      place: null,
    });
  }
  for (const m of matches) {
    if (m.stage !== "pool" || (pool !== undefined && m.pool !== pool)) continue;
    const result = matchResult(m);
    for (const side of ["a", "b"] as const) {
      const r = rows.get(m[side] ?? "");
      if (!r) continue;
      r.scheduled++;
      if (!result) continue;
      r.decided++;
      r.scored += (side === "a" ? m.sa : m.sb) ?? 0;
      r.conceded += (side === "a" ? m.sb : m.sa) ?? 0;
      if (result === "draw") {
        r.drawn++;
        r.points += t.draw;
      } else if (result === side) {
        r.won++;
        r.points += t.win;
      } else {
        r.lost++;
        if (m.forfeit !== side) r.points += t.loss;
      }
    }
  }
  return [...rows.values()].sort(compareStandings);
}

export function compareStandings(a: Standing, b: Standing): number {
  return (
    b.points - a.points ||
    b.scored - b.conceded - (a.scored - a.conceded) ||
    b.scored - a.scored
  );
}

/**
 * Overall finishing order. Knockout results come first (winner of the final, loser of the final,
 * play-off, then by how far each side got); teams that only played pools follow on pool points.
 */
export function tournamentStandings(
  t: Tournament,
  matches: readonly Match[],
  teamIds: ReadonlySet<Id>,
): { rows: Standing[]; finished: boolean } {
  const mine = matches.filter((m) => (m.a && teamIds.has(m.a)) || (m.b && teamIds.has(m.b)));
  const rows = poolTable(t, mine, teamIds);
  const depth = new Map<Id, number>(); // smaller is better
  for (const m of mine) {
    if (m.stage !== "knockout") continue;
    const result = matchResult(m);
    for (const side of ["a", "b"] as const) {
      const id = m[side];
      const row = rows.find((r) => r.teamId === id);
      if (!id || !row) continue;
      row.scheduled++;
      if (result) row.decided++;
      const won = result === side;
      const round = m.round ?? 1;
      const d =
        round === 1 ? (won ? 0 : 1) : round === 0 ? (won ? 2 : 3) : /* out in the round of 2n */ 4 + round;
      depth.set(id, Math.min(depth.get(id) ?? Infinity, d));
    }
  }
  const level = (r: Standing) => depth.get(r.teamId) ?? Infinity;
  const compare = (a: Standing, b: Standing) => {
    const la = level(a);
    const lb = level(b);
    if (la !== lb) return la < lb ? -1 : 1;
    return la === Infinity ? compareStandings(a, b) : 0;
  };
  rows.sort(compare);
  let place = 0;
  rows.forEach((r, i) => {
    if (r.decided === 0) return;
    const prev = rows[i - 1];
    if (!prev || prev.decided === 0 || compare(prev, r) !== 0) place = i + 1;
    r.place = place;
  });
  const finished = mine.length > 0 && mine.every((m) => matchResult(m) !== null);
  return { rows, finished };
}

/** Deal teams into pools, keeping teams from one group apart where possible. */
export function drawPools(teams: readonly { id: Id; group: string }[], pools: number): Id[][] {
  const out: { id: Id; group: string }[][] = Array.from({ length: Math.max(1, pools) }, () => []);
  const size = new Map<string, number>();
  for (const t of teams) size.set(t.group, (size.get(t.group) ?? 0) + 1);
  // Place the groups with most teams first: they are the hardest to keep apart.
  const order = [...teams].sort((a, b) => size.get(b.group)! - size.get(a.group)! || a.group.localeCompare(b.group));
  for (const team of order) {
    const smallest = Math.min(...out.map((p) => p.length));
    const open = out.filter((p) => p.length === smallest);
    const clashes = (p: { group: string }[]) => p.filter((t) => t.group === team.group).length;
    open.sort((a, b) => clashes(a) - clashes(b));
    open[0]!.push(team);
  }
  return out.map((p) => p.map((t) => t.id));
}

/** Everyone plays everyone once, in rounds where nobody plays twice. */
export function roundRobin(ids: readonly Id[]): [Id, Id][][] {
  const ring: (Id | null)[] = ids.length % 2 ? [...ids, null] : [...ids];
  const rounds: [Id, Id][][] = [];
  for (let r = 0; r < ring.length - 1; r++) {
    const round: [Id, Id][] = [];
    for (let i = 0; i < ring.length / 2; i++) {
      const a = ring[i];
      const b = ring[ring.length - 1 - i];
      if (a && b) round.push(r % 2 ? [b, a] : [a, b]);
    }
    rounds.push(round);
    ring.splice(1, 0, ring.pop()!);
  }
  return rounds;
}

/** First knockout round for seeds in order: best plays worst, and 1 can only meet 2 in the final. */
export function bracket(seeds: readonly Id[]): [Id | null, Id | null][] {
  let size = 2;
  while (size < seeds.length) size *= 2;
  let order = [1, 2];
  while (order.length < size) {
    const n = order.length * 2 + 1;
    order = order.flatMap((s) => [s, n - s]);
  }
  const out: [Id | null, Id | null][] = [];
  for (let i = 0; i < order.length; i += 2) out.push([seeds[order[i]! - 1] ?? null, seeds[order[i + 1]! - 1] ?? null]);
  return out;
}
