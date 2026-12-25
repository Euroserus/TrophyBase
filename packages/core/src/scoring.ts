import type { CompState, WithId } from "./state.ts";
import { sectionColour, sectionIcon, sectionOfTrophy } from "./sections.ts";
import { sheetKey } from "./state.ts";
import { tournamentStandings } from "./tournament.ts";
import type {
  Activity,
  Award,
  CompSettings,
  Criterion,
  Id,
  Match,
  Outcome,
  PublishedResults,
  Scoring,
  Section,
  Sheet,
  Team,
  Trophy,
  TrophySource,
} from "./types.ts";

export type Progress = "none" | "partial" | "complete" | "excused";

export interface ActivityRow {
  teamId: Id;
  progress: Progress;
  /** Marks before weighting, out of ActivityResult.max. */
  raw: number;
  /** What counts towards trophies, out of ActivityResult.worth. */
  points: number;
  outcome: Outcome | null;
  /** Measured value (seconds, metres...) for measured activities. */
  value: number | null;
  place: number | null;
  warnings: string[];
}

export interface ActivityResult {
  activity: WithId<Activity>;
  max: number;
  worth: number;
  rows: Map<Id, ActivityRow>;
}

export interface TrophyRow {
  teamId: Id;
  total: number;
  place: number;
  tied: boolean;
  /** Settled by a tie-breaker rather than by the total. */
  tieBroken: boolean;
  penalties: number;
  /** Activities that count towards this trophy and are not finished for this team. */
  missing: Id[];
  parts: { source: TrophySource; points: number; max: number }[];
}

export interface TrophyResult {
  trophy: WithId<Trophy>;
  max: number;
  rows: TrophyRow[];
  activityIds: Id[];
}

export interface Results {
  activities: Map<Id, ActivityResult>;
  trophies: TrophyResult[];
}

/** Clears floating point dust so that 0.1 + 0.2 ties with 0.3. */
const clean = (n: number) => Math.round(n * 1e6) / 1e6;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const sum = (ns: Iterable<number>) => {
  let t = 0;
  for (const n of ns) t += n;
  return t;
};

/** Points one criterion earns for the number a judge entered. */
export function criterionPoints(c: Criterion, v: number): number {
  switch (c.kind) {
    case "check":
      return v ? c.max : 0;
    case "count":
      return clamp(v * (c.each ?? 1), 0, c.max);
    case "deduct":
      return clamp(c.max - v * (c.each ?? 1), 0, c.max);
    default:
      return clamp(v, 0, c.max);
  }
}

export function criterionProblem(c: Criterion, v: number): string | null {
  if (v < 0) return `${c.name}: ${v} is below zero`;
  if ((c.kind === "points" || c.kind === "choice") && v > c.max) return `${c.name}: ${v} is more than ${c.max}`;
  return null;
}

export function awardMax(a: Award): number {
  switch (a.kind) {
    case "places":
      return Math.max(0, a.finished, a.attempted, ...a.table);
    case "bands":
      return Math.max(0, a.beyond, ...a.bands.map((b) => b.points));
    default:
      return a.max;
  }
}

/** The cells a judge fills in for one team. */
export function cellsFor(s: Scoring): string[] {
  switch (s.kind) {
    case "criteria":
      return s.criteria.map((c) => c.id);
    case "measure":
      return Array.from({ length: Math.max(1, s.attempts) }, (_, i) => `a${i + 1}`);
    case "placing":
      return ["place"];
    case "tournament":
      return [];
  }
}

export function activityMax(activity: Activity, matches: readonly Match[] = []): number {
  const s = activity.scoring;
  switch (s.kind) {
    case "criteria":
      return sum(s.criteria.map((c) => c.max));
    case "measure":
    case "placing":
      return awardMax(s.award);
    case "tournament": {
      if (s.max != null) return s.max;
      const played = new Map<Id, number>();
      for (const m of matches) {
        if (m.stage !== "pool") continue;
        for (const t of [m.a, m.b]) if (t) played.set(t, (played.get(t) ?? 0) + 1);
      }
      return Math.max(0, ...played.values()) * s.win + Math.max(0, ...s.table);
    }
  }
}

export function takesPart(activity: Pick<Activity, "divisionIds">, team: Pick<Team, "divisionId">): boolean {
  const ids = activity.divisionIds;
  return !ids?.length || (!!team.divisionId && ids.includes(team.divisionId));
}

/** Competition ranking: `better` returns a negative number when a beats b, 0 for a tie. */
export function rank<T>(
  items: readonly T[],
  better: (a: T, b: T) => number,
  ties: CompSettings["ties"] = "standard",
): { item: T; place: number; tied: boolean }[] {
  const sorted = [...items].sort(better);
  const out: { item: T; place: number; tied: boolean }[] = [];
  sorted.forEach((item, i) => {
    const prev = out[i - 1];
    if (prev && better(prev.item, item) === 0) {
      prev.tied = true;
      out.push({ item, place: prev.place, tied: true });
    } else {
      out.push({ item, place: prev ? (ties === "dense" ? prev.place + 1 : i + 1) : 1, tied: false });
    }
  });
  return out;
}

function measured(s: Extract<Scoring, { kind: "measure" }>, attempts: number[]): number | null {
  if (!attempts.length) return null;
  if (s.take === "sum") return clean(sum(attempts));
  if (s.take === "average") return clean(sum(attempts) / attempts.length);
  return s.better === "high" ? Math.max(...attempts) : Math.min(...attempts);
}

function placePoints(a: Extract<Award, { kind: "places" }>, place: number): number {
  return a.table[place - 1] ?? a.finished;
}

function awardPoints(
  award: Award,
  better: "high" | "low",
  value: number,
  place: number,
  field: readonly number[],
): number {
  switch (award.kind) {
    case "places":
      return placePoints(award, place);
    case "bands": {
      const bands = [...award.bands].sort((a, b) => (better === "low" ? a.limit - b.limit : b.limit - a.limit));
      const hit = bands.find((b) => (better === "low" ? value <= b.limit : value >= b.limit));
      return hit ? hit.points : award.beyond;
    }
    case "linear": {
      const best = better === "high" ? Math.max(...field) : Math.min(...field);
      const worst = better === "high" ? Math.min(...field) : Math.max(...field);
      if (best === worst) return award.max;
      return award.min + ((value - worst) / (best - worst)) * (award.max - award.min);
    }
    case "raw":
      return clamp(value * award.factor, 0, award.max);
  }
}

function roundPoints(n: number, how: Activity["round"]): number {
  const c = clean(n);
  if (how === "nearest") return Math.round(c);
  if (how === "up") return Math.ceil(c);
  if (how === "down") return Math.floor(c);
  return c;
}

export function scoreActivity(state: CompState, activity: WithId<Activity>): ActivityResult {
  const matches = state.matches.get(activity.id) ?? [];
  const max = activityMax(activity, matches);
  const worth = activity.worth ?? max;
  const teams = state.teams.filter((t) => t.status !== "withdrawn" && takesPart(activity, t));
  const s = activity.scoring;
  const rows = new Map<Id, ActivityRow>();
  const sheets = new Map<Id, Sheet | undefined>();

  for (const team of teams) {
    const key = sheetKey(activity.id, team.id);
    const sheet = state.sheets.get(key);
    sheets.set(team.id, sheet);
    const cells = state.scores.get(key);
    const row: ActivityRow = {
      teamId: team.id,
      progress: "none",
      raw: 0,
      points: 0,
      outcome: sheet?.outcome ?? null,
      value: null,
      place: null,
      warnings: [],
    };
    rows.set(team.id, row);

    if (s.kind === "criteria") {
      let entered = 0;
      for (const c of s.criteria) {
        const judges = cells?.get(c.id);
        // Marks from before a panel was switched on or off still count.
        const values = judges ? [...judges.values()] : [];
        if (!values.length) continue;
        entered++;
        for (const v of values) {
          const problem = criterionProblem(c, v);
          if (problem) row.warnings.push(problem);
        }
        row.raw += sum(values.map((v) => criterionPoints(c, v))) / values.length;
      }
      row.raw = clean(row.raw);
      row.progress = entered === 0 ? "none" : entered < s.criteria.length ? "partial" : "complete";
    } else if (s.kind === "measure") {
      const attempts = cellsFor(s)
        .map((c) => average(cells?.get(c)))
        .filter((v): v is number => v !== null);
      row.value = measured(s, attempts);
      row.progress = attempts.length === 0 ? "none" : attempts.length < s.attempts ? "partial" : "complete";
    } else if (s.kind === "placing") {
      row.value = average(cells?.get("place"));
      row.progress = row.value === null ? "none" : "complete";
    }
  }

  const groups = new Map<string, ActivityRow[]>();
  for (const team of teams) {
    const group = activity.rankWithin === "division" ? (team.divisionId ?? "") : "";
    groups.set(group, [...(groups.get(group) ?? []), rows.get(team.id)!]);
  }

  if (s.kind === "measure") {
    for (const group of groups.values()) {
      const field = group.filter((r) => r.value !== null && !r.outcome);
      const values = field.map((r) => r.value!);
      const order = (a: ActivityRow, b: ActivityRow) =>
        s.better === "high" ? clean(b.value! - a.value!) : clean(a.value! - b.value!);
      for (const { item, place } of rank(field, order)) {
        item.place = place;
        item.raw = clean(awardPoints(s.award, s.better, item.value!, place, values));
      }
    }
  } else if (s.kind === "placing") {
    for (const r of rows.values()) {
      if (r.value === null || r.outcome) continue;
      r.place = r.value;
      r.raw = placePoints(s.award, r.value);
    }
  } else if (s.kind === "tournament") {
    for (const group of groups.values()) {
      const ids = new Set(group.map((r) => r.teamId));
      const standings = tournamentStandings(s, matches, ids);
      for (const st of standings.rows) {
        const r = rows.get(st.teamId)!;
        r.progress = st.scheduled === 0 ? "none" : st.decided === 0 ? "none" : standings.finished ? "complete" : "partial";
        r.value = st.points;
        r.place = st.place;
        r.raw = clean(st.points + (standings.finished && st.place ? (s.table[st.place - 1] ?? 0) : 0));
      }
    }
  }

  for (const r of rows.values()) {
    const sheet = sheets.get(r.teamId);
    if (typeof sheet?.total === "number") {
      if (sheet.total > max) r.warnings.push(`Total ${sheet.total} is more than ${max}`);
      r.raw = clamp(sheet.total, 0, max);
      r.progress = "complete";
    }
    if (r.outcome) {
      r.progress = r.outcome === "excused" ? "excused" : "complete";
      if (r.outcome !== "dnf") r.raw = 0;
      else if ((s.kind === "measure" || s.kind === "placing") && s.award.kind === "places") r.raw = s.award.attempted;
      else if (s.kind === "measure") r.raw = 0;
    } else if (r.progress === "partial" && sheet?.status && sheet.status !== "open") {
      // A judge who hands in a sheet with blanks has decided those blanks are worth nothing.
      r.progress = "complete";
    }
    const scaled = max > 0 ? (r.raw / max) * worth : 0;
    r.points = Math.max(0, clean(roundPoints(scaled, activity.round) - (sheet?.penalty ?? 0)));
    if (r.progress === "none" || r.progress === "excused") r.points = 0;
  }
  return { activity, max: clean(max), worth: clean(worth), rows };
}

function average(judges: Map<string, number> | undefined): number | null {
  if (!judges?.size) return null;
  return clean(sum(judges.values()) / judges.size);
}

/** Activities a trophy source refers to. Drafts never count. */
export function sourceActivities(state: Pick<CompState, "activities">, source: TrophySource): WithId<Activity>[] {
  return state.activities.filter(
    (a) =>
      a.status !== "draft" &&
      (source.type === "all" ||
        (source.type === "section" && a.sectionId === source.id) ||
        (source.type === "activity" && a.id === source.id)),
  );
}

export function scoreTrophy(state: CompState, activities: Map<Id, ActivityResult>, trophy: WithId<Trophy>): TrophyResult {
  const teams = state.teams.filter(
    (t) => t.status !== "withdrawn" && (!trophy.divisionId || t.divisionId === trophy.divisionId),
  );
  const penaltyFor = new Map<Id, number>();
  for (const p of state.penalties) penaltyFor.set(p.teamId, (penaltyFor.get(p.teamId) ?? 0) + p.points);

  // In a plain sum an activity counts once, however many sources mention it.
  const seen = new Set<Id>();
  const sources = trophy.sources.map((source) => {
    const list = sourceActivities(state, source).filter((a) => trophy.mode === "weighted" || !seen.has(a.id));
    for (const a of list) seen.add(a.id);
    return { source, list: list.map((a) => activities.get(a.id)!) };
  });

  const tally = (list: ActivityResult[], teamId: Id) => {
    let points = 0;
    let counted = 0;
    let full = 0;
    for (const a of list) {
      const r = a.rows.get(teamId);
      if (!r) continue; // not for this team's division
      full += a.worth;
      if (r.progress === "excused") continue;
      counted += a.worth;
      points += r.points;
    }
    // Excused activities are left out and the rest scaled up, so nobody loses by being excused.
    return { points: counted > 0 ? (points / counted) * full : 0, full };
  };

  const rows = teams.map((team) => {
    const parts = sources.map(({ source, list }) => {
      const t = tally(list, team.id);
      if (trophy.mode === "sum") return { source, points: clean(t.points), max: clean(t.full) };
      const weight = source.weight ?? 0;
      return { source, points: clean(t.full > 0 ? (t.points / t.full) * weight : 0), max: weight };
    });
    const penalties = trophy.penalties ? (penaltyFor.get(team.id) ?? 0) : 0;
    const missing = [...seen].filter((id) => {
      const r = activities.get(id)!.rows.get(team.id);
      return r && (r.progress === "none" || r.progress === "partial");
    });
    return {
      teamId: team.id,
      total: clean(sum(parts.map((p) => p.points)) - penalties),
      place: 0,
      tied: false,
      tieBroken: false,
      penalties,
      missing,
      parts,
      breakers: (trophy.tieBreakers ?? []).map((source) =>
        clean(tally(sourceActivities(state, source).map((a) => activities.get(a.id)!), team.id).points),
      ),
    };
  });

  const compare = (a: (typeof rows)[number], b: (typeof rows)[number]) => {
    if (a.total !== b.total) return b.total - a.total;
    for (let i = 0; i < a.breakers.length; i++) {
      if (a.breakers[i] !== b.breakers[i]) return b.breakers[i]! - a.breakers[i]!;
    }
    return 0;
  };
  const ranked = rank(rows, compare, state.settings.ties).map(({ item, place, tied }) => {
    const { breakers: _, ...row } = item;
    const tieBroken = !tied && rows.some((o) => o !== item && o.total === item.total);
    return { ...row, place, tied, tieBroken };
  });
  return {
    trophy,
    max: clean(Math.max(0, ...ranked.map((r) => sum(r.parts.map((p) => p.max))))),
    rows: ranked,
    activityIds: [...seen],
  };
}

export function computeResults(state: CompState): Results {
  const activities = new Map<Id, ActivityResult>();
  for (const a of state.activities) activities.set(a.id, scoreActivity(state, a));
  return { activities, trophies: state.trophies.map((t) => scoreTrophy(state, activities, t)) };
}

export function formatPoints(n: number, decimals: number): string {
  return clean(n).toFixed(decimals);
}

const lookOf = (s: Section | undefined) => (s ? { colour: sectionColour(s), icon: sectionIcon(s) } : {});

export function publishResults(state: CompState, results: Results, trophyIds: ReadonlySet<Id>, at: number): PublishedResults {
  const { name, theme, venue, startDate, endDate, accent, decimals, footnote } = state.settings;
  const teams = new Map(state.teams.map((t) => [t.id, t]));
  const divisions = new Map(state.divisions.map((d) => [d.id, d.name]));
  return {
    at,
    comp: { name, theme, venue, startDate, endDate, accent, decimals, footnote },
    trophies: results.trophies
      .filter((t) => trophyIds.has(t.trophy.id))
      .map((t) => ({
        name: t.trophy.name,
        description: t.trophy.description,
        division: t.trophy.divisionId ? divisions.get(t.trophy.divisionId) : undefined,
        ...lookOf(sectionOfTrophy(state, t.trophy)),
        max: t.max,
        rows: t.rows.map((r) => ({
          place: r.place,
          number: teams.get(r.teamId)!.number,
          team: teams.get(r.teamId)!.name,
          total: r.total,
        })),
      })),
  };
}
