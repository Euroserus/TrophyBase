import { randomId } from "./hlc.ts";
import type { Activity, Criterion, CriterionKind, Id, Section } from "./types.ts";

/**
 * Mark sheets as plain text, quick to type and easy to paste from a document:
 *
 *   ## Construction
 *   3. Raft frame @15:00
 *   > One mark off for each loose lashing
 *   Lashings tight: 15
 *   Fire extinguisher present: 1 check
 *   Lifejackets: 6 count
 *   No penalties: 10 deduct
 *   Completed on time: choice On time=3, Within 5 minutes=2, Late=0
 */
export interface Outline {
  sections: (Section & { id: Id })[];
  activities: (Activity & { id: Id })[];
  problems: { line: number; text: string }[];
}

const KINDS: readonly CriterionKind[] = ["points", "check", "count", "deduct"];

export function parseOutline(text: string, makeId: (kind: "s" | "a", number: string) => Id = () => randomId()): Outline {
  const out: Outline = { sections: [], activities: [], problems: [] };
  let section: Outline["sections"][number] | undefined;
  let criteria: Criterion[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim().replace(/^[-•*]\s+/, "");
    if (!line) return;
    const heading = /^##?\s+(.+)$/.exec(line);
    if (heading) {
      const name = heading[1]!.trim();
      section = { id: makeId("s", String(out.sections.length + 1)), name, order: out.sections.length + 1 };
      out.sections.push(section);
      return;
    }
    const current = out.activities[out.activities.length - 1];
    if (line.startsWith(">")) {
      if (!current) out.problems.push({ line: i + 1, text: raw });
      else current.instructions = [current.instructions, line.slice(1).trim()].filter(Boolean).join("\n");
      return;
    }
    // "@15:00" would otherwise read as a mark of 00.
    const timed = /\s@\d{1,2}:\d{2}$/.test(line);
    const criterion = current && !timed && parseCriterion(line, criteria.length + 1);
    if (criterion) {
      criteria.push(criterion);
      return;
    }
    const activity = /^([A-Za-z]{0,3}\d+[a-z]?)[.):]?\s+(.+?)(?:\s+@(\d{1,2}:\d{2}))?$/.exec(line);
    if (activity) {
      const [, number, name, opens] = activity as unknown as [string, string, string, string?];
      criteria = [];
      out.activities.push({
        id: makeId("a", number),
        number,
        name,
        sectionId: section?.id ?? null,
        order: out.activities.length + 1,
        status: "open",
        ...(opens ? { opens } : {}),
        scoring: { kind: "criteria", criteria },
      });
      return;
    }
    out.problems.push({ line: i + 1, text: raw });
  });
  return out;
}

function parseCriterion(line: string, index: number): Criterion | null {
  const id = `c${index}`;
  const choice = /^(.+?):\s*choice\s+(.+)$/i.exec(line);
  if (choice) {
    const options = choice[2]!.split(",").map((o) => {
      const at = o.lastIndexOf("=");
      return { label: o.slice(0, at).trim(), points: Number(o.slice(at + 1)) };
    });
    if (options.some((o) => !o.label || !Number.isFinite(o.points))) return null;
    return { id, name: choice[1]!.trim(), kind: "choice", max: Math.max(0, ...options.map((o) => o.points)), options };
  }
  // "Name: 5", "Name (5)", "Name | 5", "Name <tab> 5", optionally followed by a kind and points each.
  const m =
    /^(.+?)\s*(?::|\||\t)\s*(\d+(?:\.\d+)?)(?:\s*(?:marks?|points?|pts?))?(?:\s+(points|check|count|deduct)(?:\s+(\d+(?:\.\d+)?))?)?$/i.exec(line) ??
    /^(\D.*?)\s*\((\d+(?:\.\d+)?)\s*(?:marks?|points?|pts?)?\)$/i.exec(line);
  if (!m) return null;
  const kind = (m[3]?.toLowerCase() ?? "points") as CriterionKind;
  if (!KINDS.includes(kind)) return null;
  return {
    id,
    name: m[1]!.trim(),
    kind,
    max: Number(m[2]),
    ...(kind === "count" || kind === "deduct" ? { each: Number(m[4] ?? 1) } : {}),
  };
}
