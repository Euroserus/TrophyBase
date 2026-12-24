import { DEFAULT_SETTINGS, type Activity, type CompSettings, type Criterion, type Doc, type Sheet, type Team, type Trophy } from "@trophybase/core";

/** Written by tools/access-export.ps1. */
export interface AccessExport {
  format: "trophybase.access/1";
  tests: { TestID: string; TestTime: string | null; TestDescription: string; TestStatus: boolean; TestWeight: number; TestRoundUp: boolean; TestInstructions: string | null }[];
  criteria: { TestID: string; BreakdownID: number; TestBreakdown: string | null; TestMaxMark: number | null }[];
  teams: { TeamID: string; TeamGroupName: string; TeamStatus: boolean }[];
  results: { TestID: string; TeamID: string; TestActualMark: number | null; TestPenalty: number | null; TestJudgeComment: string | null }[];
  trophies: { TrophyID: number; TrophyDescription: string; TrophyOverall: boolean }[];
  sources: { TrophyID: number; TestID: string }[];
  settings: { SysCompName: string | null; SysStartDate: string | null; SysEndDate: string | null; SysFootnote: string | null }[];
}

type NewDoc = Pick<Doc, "entity" | "key" | "data">;

/** The old system called everything a test. Prefixes like "BASE 3 - " become sections. */
export function fromAccess(x: AccessExport): { name: string; docs: NewDoc[]; marks: NewDoc[] } {
  if (x?.format !== "trophybase.access/1") throw new Error("That is not an export from the Access scoring system.");
  const docs: NewDoc[] = [];
  const marks: NewDoc[] = [];
  const add = (entity: Doc["entity"], key: string, data: unknown) => docs.push({ entity, key, data });
  const id = (kind: string, n: string | number) => `${kind}${String(n).trim().replace(/[^\w-]/g, "_")}`;

  const s = x.settings[0];
  const name = s?.SysCompName || "Imported competition";
  add("comp", "main", {
    ...DEFAULT_SETTINGS,
    name,
    startDate: s?.SysStartDate?.slice(0, 10),
    endDate: s?.SysEndDate?.slice(0, 10),
    footnote: s?.SysFootnote ?? undefined,
  } satisfies CompSettings);

  const sections = new Map<string, string>();
  const tests = [...x.tests].sort((a, b) => a.TestID.localeCompare(b.TestID, "en", { numeric: true }));
  tests.forEach((t, i) => {
    const m = /^(.*?[A-Za-z.])\s*\d+\s*[-–:]\s*(.+)$/.exec(t.TestDescription);
    const group = m ? m[1]!.trim() : "Other";
    if (!sections.has(group)) {
      sections.set(group, id("s", sections.size + 1));
      add("section", sections.get(group)!, { name: titleCase(group), order: sections.size });
    }
    const criteria = x.criteria
      .filter((c) => c.TestID === t.TestID && c.TestBreakdown)
      .sort((a, b) => a.BreakdownID - b.BreakdownID)
      .map((c, n): Criterion => ({ id: `c${n + 1}`, name: c.TestBreakdown!, kind: "points", max: c.TestMaxMark ?? 0 }));
    const max = criteria.reduce((n, c) => n + c.max, 0);
    const time = t.TestTime?.slice(11, 16);
    add("activity", id("a", t.TestID), {
      number: String(Number(t.TestID) || t.TestID),
      name: m ? m[2]! : t.TestDescription,
      sectionId: sections.get(group)!,
      order: i + 1,
      status: t.TestStatus ? "open" : "draft",
      instructions: t.TestInstructions ?? undefined,
      opens: time && time !== "00:00" ? time : undefined,
      worth: t.TestWeight === 100 ? null : (max * t.TestWeight) / 100,
      round: t.TestWeight === 100 || !t.TestRoundUp ? "none" : "up",
      scoring: { kind: "criteria", criteria },
    } satisfies Activity);
  });

  for (const t of x.teams) {
    add("team", id("t", t.TeamID), {
      number: String(Number(t.TeamID) || t.TeamID),
      name: t.TeamGroupName,
      status: t.TeamStatus ? "active" : "withdrawn",
    } satisfies Team);
  }

  x.trophies.forEach((t, i) => {
    const mine = x.sources.filter((q) => q.TrophyID === t.TrophyID).map((q) => q.TestID);
    add("trophy", id("trophy", t.TrophyID), {
      name: t.TrophyDescription,
      order: i + 1,
      mode: "sum",
      overall: t.TrophyOverall,
      penalties: t.TrophyOverall,
      places: 3,
      sources: mine.length === x.tests.length ? [{ type: "all" }] : mine.map((q) => ({ type: "activity" as const, id: id("a", q) })),
    } satisfies Trophy);
  });

  // The old system kept only a total for each team, and a 0 for anything not captured.
  for (const r of x.results) {
    if (!r.TestActualMark && !r.TestPenalty && !r.TestJudgeComment) continue;
    marks.push({
      entity: "sheet",
      key: `${id("a", r.TestID)}/${id("t", r.TeamID)}`,
      data: {
        status: "done",
        total: r.TestActualMark ?? 0,
        ...(r.TestPenalty ? { penalty: r.TestPenalty } : {}),
        ...(r.TestJudgeComment ? { comment: r.TestJudgeComment } : {}),
      } satisfies Sheet,
    });
  }
  return { name, docs, marks };
}

const titleCase = (s: string) => (s === s.toUpperCase() && s.length > 3 ? s[0] + s.slice(1).toLowerCase() : s);
