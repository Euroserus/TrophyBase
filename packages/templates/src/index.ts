import { DEFAULT_SETTINGS, parseOutline } from "@trophybase/core";
import type { Activity, CompSettings, Division, Id, Scoring, Template, Trophy } from "@trophybase/core";
import beaverRose from "./beaver-rose.txt?raw";
import gordonShield from "./gordon-shield.txt?raw";
import kontikiFringe from "./kon-tiki-fringe.txt?raw";
import kontikiRaft from "./kon-tiki-raft.txt?raw";

interface Plan extends Pick<Template, "id" | "name" | "summary" | "tags"> {
  outline: string;
  settings?: Partial<CompSettings>;
  divisions?: (Division & { id: Id })[];
  /** Changes to activities the outline cannot express, by activity number. */
  adjust?: Record<string, Partial<Activity>>;
  /** Section ids are s1, s2... in outline order. */
  trophies: (Omit<Trophy, "order" | "penalties" | "places" | "mode"> & Partial<Trophy> & { id: Id })[];
}

function build(p: Plan): Template {
  const outline = parseOutline(p.outline, (kind, number) => `${kind}${number}`);
  if (outline.problems.length) throw new Error(`${p.id}: cannot read line ${outline.problems[0]!.line}`);
  const strip = <T extends { id: Id }>({ id: _, ...rest }: T) => rest;
  return {
    format: "trophybase.template/1",
    id: p.id,
    name: p.name,
    summary: p.summary,
    tags: p.tags,
    author: "TrophyBase",
    docs: [
      { entity: "comp", key: "main", data: { ...DEFAULT_SETTINGS, name: p.name, ...p.settings } },
      ...(p.divisions ?? []).map((d) => ({ entity: "division" as const, key: d.id, data: strip(d) })),
      ...outline.sections.map((s) => ({ entity: "section" as const, key: s.id, data: strip(s) })),
      ...outline.activities.map((a) => ({
        entity: "activity" as const,
        key: a.id,
        data: { ...strip(a), order: Number(a.number), ...p.adjust?.[a.number] },
      })),
      ...p.trophies.map((t, i) => ({
        entity: "trophy" as const,
        key: t.id,
        data: { order: i + 1, mode: "sum", penalties: !!t.overall, places: 3, ...strip(t) },
      })),
    ],
  };
}

const PODIUM = [15, 10, 5];
const cup: Scoring = { kind: "tournament", win: 2, draw: 1, loss: 0, table: PODIUM };
const SENIOR = "senior";
const JUNIOR = "junior";
const bySection = (id: Id, weight: number) => ({ type: "section" as const, id, weight });
const byActivity = (id: Id, weight?: number) => ({ type: "activity" as const, id, weight });
const byDivision = { rankWithin: "division" as const };

const fringeShares = [
  byActivity("a1", 15),
  byActivity("a2", 15),
  byActivity("a3", 5),
  byActivity("a4", 15),
  byActivity("a5", 10),
  byActivity("a6", 10),
  byActivity("a7", 5),
  bySection("s3", 25),
];
const eachDivision = (id: Id, name: string, source: Trophy["sources"][number]) =>
  [SENIOR, JUNIOR].map((d) => ({
    id: `${id}-${d}`,
    name: `${name} (${d === SENIOR ? "Senior" : "Junior"})`,
    divisionId: d,
    sources: [source],
    places: 1,
  }));

export const TEMPLATES: Template[] = [
  build({
    id: "kon-tiki-raft",
    name: "Kon-Tiki Raft",
    summary: "30 tests from the 2026 raft rubric (590 marks), with the Neville Coxon, DB McEwan, John Stratton and Safmarine trophies.",
    tags: ["Sea Scouts", "Raft building"],
    outline: kontikiRaft,
    settings: { accent: "#0b4f7d" },
    adjust: {
      "15": {
        scoring: { kind: "placing", award: { kind: "places", table: [10, 8, 6, 5, 4], finished: 2, attempted: 1 } },
      },
    },
    trophies: [
      { id: "coxon", name: "Neville Coxon Trophy", description: "Overall", overall: true, sources: [{ type: "all" }] },
      { id: "mcewan", name: "DB McEwan Shield", description: "Construction", sources: [{ type: "section", id: "s2" }] },
      { id: "stratton", name: "John Stratton Trophy", description: "Cooking", sources: [{ type: "section", id: "s4" }] },
      { id: "safmarine", name: "Safmarine Trophy", description: "STAs", sources: [{ type: "section", id: "s5" }] },
      { id: "spotlight", name: "Spotlight Award", description: "Raft theme and decoration", places: 1, sources: [byActivity("a7")] },
    ],
  }),
  build({
    id: "kon-tiki-fringe",
    name: "Kon-Tiki Fringe",
    summary: "Pooled tournaments, catapult, cross-country, wide game and STAs, ranked separately for seniors and juniors.",
    tags: ["Sea Scouts", "Tournaments", "Two divisions"],
    outline: kontikiFringe,
    settings: { accent: "#0b4f7d", decimals: 2 },
    divisions: [
      { id: SENIOR, name: "Senior", order: 1, eligibility: "8 Scouts who have not turned 18" },
      { id: JUNIOR, name: "Junior", order: 2, eligibility: "8 Scouts who have not turned 14.5" },
    ],
    adjust: {
      "1": { scoring: cup, ...byDivision },
      "2": { scoring: cup, ...byDivision },
      "3": { scoring: cup, ...byDivision },
      "4": {
        ...byDivision,
        scoring: {
          kind: "measure",
          unit: "number",
          unitLabel: "m",
          better: "high",
          attempts: 3,
          take: "best",
          award: { kind: "places", table: [15, 12, 10, 8, 7, 6, 5, 4, 3], finished: 2, attempted: 1 },
        },
      },
    },
    trophies: [
      {
        id: "lawson",
        name: "Andrew Lawson Trophy",
        description: "Senior overall",
        overall: true,
        divisionId: SENIOR,
        mode: "weighted",
        sources: fringeShares,
        tieBreakers: [{ type: "section", id: "s3" }],
      },
      {
        id: "terblanche",
        name: "Stef Terblanche Trophy",
        description: "Junior overall",
        overall: true,
        divisionId: JUNIOR,
        mode: "weighted",
        sources: fringeShares,
        tieBreakers: [{ type: "section", id: "s3" }],
      },
      ...eachDivision("tug", "Tug-of-war", byActivity("a2")),
      ...eachDivision("volleyball", "Volleyball", byActivity("a1")),
      ...eachDivision("catapult", "Catapult", byActivity("a4")),
      ...eachDivision("sta", "Fringe STAs", { type: "section", id: "s3" }),
      ...eachDivision("dress", "Dress-up", byActivity("a7")),
    ],
  }),
  build({
    id: "beaver-rose",
    name: "Beaver Rose",
    summary: "Patrol camping competition: advancement tests, night bases, campsite inspections, meals and STAs (2024 mark sheets).",
    tags: ["Patrol camp"],
    outline: beaverRose,
    settings: { accent: "#8a1f3d" },
    trophies: [
      { id: "overall", name: "Beaver Rose", description: "Overall", overall: true, sources: [{ type: "all" }] },
      { id: "meals", name: "Richard Story Trophy", description: "Meals", sources: [{ type: "section", id: "s5" }] },
      { id: "stas", name: "STAs", sources: [{ type: "section", id: "s4" }] },
      { id: "campsite", name: "Campsite", sources: [{ type: "section", id: "s3" }] },
    ],
  }),
  build({
    id: "gordon-shield",
    name: "Gordon Shield",
    summary: "48 tests from the 2026 competition: 24 bases, campsite, cooking and STAs.",
    tags: ["Patrol camp"],
    outline: gordonShield,
    settings: { accent: "#1f6b3a" },
    trophies: [
      { id: "overall", name: "Gordon Shield", description: "Overall", overall: true, sources: [{ type: "all" }] },
      { id: "stas", name: "STAs", sources: [{ type: "section", id: "s4" }] },
      { id: "cooking", name: "Cooking", sources: [{ type: "section", id: "s2" }] },
      { id: "bases", name: "Bases", sources: [{ type: "section", id: "s1" }] },
      { id: "campsite", name: "Campsite", sources: [{ type: "section", id: "s3" }] },
    ],
  }),
  build({
    id: "blank",
    name: "Start from scratch",
    summary: "One overall trophy and nothing else. Add your own activities or paste a mark sheet.",
    outline: "",
    trophies: [{ id: "overall", name: "Overall", overall: true, sources: [{ type: "all" }] }],
  }),
];
