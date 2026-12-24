import { isScoped } from "./permissions.ts";
import type {
  Activity,
  CompSettings,
  Division,
  Doc,
  Entity,
  EntityData,
  Id,
  Match,
  Member,
  Penalty,
  PublishedResults,
  ScoreCell,
  Section,
  Sheet,
  Team,
  Trophy,
} from "./types.ts";

export const DEFAULT_SETTINGS: CompSettings = {
  name: "Competition",
  ties: "standard",
  decimals: 0,
  judgesSeeResults: false,
  frozen: false,
};

export type WithId<T> = T & { id: Id };

/** The documents of one competition, indexed the way screens and the scorer need them. */
export interface CompState {
  settings: CompSettings;
  divisions: WithId<Division>[];
  teams: WithId<Team>[];
  sections: WithId<Section>[];
  activities: WithId<Activity>[];
  trophies: WithId<Trophy>[];
  penalties: WithId<Penalty>[];
  members: WithId<Member>[];
  matches: Map<Id, WithId<Match>[]>;
  sheets: Map<string, Sheet>;
  /** activity/team -> cell -> judge ("" unless the activity is a panel) -> value */
  scores: Map<string, Map<string, Map<string, number>>>;
  published: PublishedResults | null;
  conflicts: Doc[];
}

export const docId = (entity: Entity, key: string) => `${entity}:${key}`;
export const sheetKey = (activity: Id, team: Id) => `${activity}/${team}`;
export const scoreKey = (activity: Id, team: Id, cell: string, judge = "") =>
  judge ? `${activity}/${team}/${cell}/${judge}` : `${activity}/${team}/${cell}`;

const natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
export const byNumber = (a: { number: string; name: string }, b: { number: string; name: string }) =>
  natural.compare(a.number, b.number) || natural.compare(a.name, b.name);
const byOrder = (a: { order: number; name: string }, b: { order: number; name: string }) =>
  a.order - b.order || natural.compare(a.name, b.name);

export function buildState(docs: Iterable<Doc>): CompState {
  const state: CompState = {
    settings: DEFAULT_SETTINGS,
    divisions: [],
    teams: [],
    sections: [],
    activities: [],
    trophies: [],
    penalties: [],
    members: [],
    matches: new Map(),
    sheets: new Map(),
    scores: new Map(),
    published: null,
    conflicts: [],
  };
  for (const doc of docs) {
    if (doc.alts?.length) state.conflicts.push(doc);
    if (doc.data == null) continue;
    const id = doc.key;
    const as = <E extends Entity>(_: E) => ({ id, ...(doc.data as EntityData[E]) });
    switch (doc.entity) {
      case "comp":
        state.settings = { ...DEFAULT_SETTINGS, ...(doc.data as CompSettings) };
        break;
      case "division":
        state.divisions.push(as("division"));
        break;
      case "team":
        state.teams.push(as("team"));
        break;
      case "section":
        state.sections.push(as("section"));
        break;
      case "activity":
        state.activities.push(as("activity"));
        break;
      case "trophy":
        state.trophies.push(as("trophy"));
        break;
      case "penalty":
        state.penalties.push(as("penalty"));
        break;
      case "member":
        state.members.push(as("member"));
        break;
      case "published":
        state.published = doc.data as PublishedResults;
        break;
      case "sheet":
        state.sheets.set(id, doc.data as Sheet);
        break;
      case "match": {
        const slash = id.indexOf("/");
        const list = state.matches.get(id.slice(0, slash)) ?? [];
        list.push({ ...(doc.data as Match), id: id.slice(slash + 1) });
        state.matches.set(id.slice(0, slash), list);
        break;
      }
      case "score": {
        const [activity, team, cell, judge = ""] = id.split("/");
        const v = (doc.data as ScoreCell).v;
        if (!activity || !team || !cell || typeof v !== "number") break;
        const row = getOr(state.scores, sheetKey(activity, team), () => new Map<string, Map<string, number>>());
        getOr(row, cell, () => new Map<string, number>()).set(judge, v);
        break;
      }
    }
  }
  state.divisions.sort(byOrder);
  state.sections.sort(byOrder);
  state.activities.sort(byOrder);
  state.trophies.sort(byOrder);
  state.teams.sort(byNumber);
  state.members.sort((a, b) => natural.compare(a.name, b.name));
  for (const list of state.matches.values()) list.sort((a, b) => a.order - b.order);
  return state;
}

function getOr<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let v = map.get(key);
  if (v === undefined) map.set(key, (v = make()));
  return v;
}

/** Which activities a judge may mark or a department head runs, with section grants expanded. */
export function judgeActivities(
  member: Pick<Member, "role" | "activities">,
  activities: Iterable<{ id: Id; sectionId?: Id | null }>,
): Set<Id> {
  const grants = new Set(member.activities ?? []);
  const all = !isScoped(member.role) || grants.has("*");
  const out = new Set<Id>();
  for (const a of activities) {
    if (all || grants.has(a.id) || (a.sectionId && grants.has(`s:${a.sectionId}`))) out.add(a.id);
  }
  return out;
}
