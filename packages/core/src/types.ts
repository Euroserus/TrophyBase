/** Everything a competition is made of. Each item is one document, addressed by entity + key. */

export type Id = string;

export type Entity =
  | "comp" // key: "main"
  | "division"
  | "team"
  | "section"
  | "activity"
  | "trophy"
  | "score" // key: activity/team/cell[/judge]
  | "sheet" // key: activity/team
  | "match" // key: activity/match
  | "penalty"
  | "member"
  | "cred" // password hashes: only ever sent to another trusted node, never to a phone
  | "session" // key: hash of a sign-in token; kept like cred, so a phone is known on cloud and PC alike
  | "published"; // key: "results"

export const CONFIG_ENTITIES: readonly Entity[] = ["comp", "division", "team", "section", "activity", "trophy"];
export const MARK_ENTITIES: readonly Entity[] = ["score", "sheet", "match", "penalty"];

export interface CompSettings {
  name: string;
  theme?: string;
  venue?: string;
  startDate?: string;
  endDate?: string;
  accent?: string;
  footnote?: string;
  /** standard: 1,1,3 - dense: 1,1,2 */
  ties: "standard" | "dense";
  decimals: 0 | 1 | 2;
  /** Whether judges can see marks outside their own activities, and the standings. */
  judgesSeeResults: boolean;
  /** Stops judges and scorers from changing marks. Admins still can. */
  frozen: boolean;
}

export interface Division {
  name: string;
  order: number;
  eligibility?: string;
}

export interface Team {
  number: string;
  name: string;
  group?: string;
  divisionId?: Id | null;
  site?: string;
  pool?: string;
  status: "active" | "withdrawn";
  notes?: string;
}

export interface Section {
  name: string;
  order: number;
  /** One of SECTION_COLOURS and SECTION_ICONS. Absent: see sectionColour and sectionIcon. */
  colour?: string;
  icon?: string;
}

export type CriterionKind =
  | "points" // 0..max in steps
  | "check" // all or nothing
  | "count" // number of things x points each, capped at max
  | "choice" // one level of a rubric
  | "deduct"; // starts at max, loses marks per fault

export interface Criterion {
  id: Id;
  name: string;
  kind: CriterionKind;
  max: number;
  step?: number;
  /** Points per item (count) or lost per fault (deduct). */
  each?: number;
  options?: { label: string; points: number }[];
  hint?: string;
}

export type Award =
  /** Points for 1st, 2nd, 3rd... then `finished` for other finishers and `attempted` for a DNF. */
  | { kind: "places"; table: number[]; finished: number; attempted: number }
  /** First band the value satisfies wins; `beyond` if none. */
  | { kind: "bands"; bands: { limit: number; points: number }[]; beyond: number }
  /** Best result earns max, worst earns min, others in proportion. */
  | { kind: "linear"; max: number; min: number }
  /** The number itself x factor, capped at max. */
  | { kind: "raw"; factor: number; max: number };

export type Scoring =
  | { kind: "criteria"; criteria: Criterion[] }
  | {
      kind: "measure";
      unit: "time" | "number";
      unitLabel?: string;
      better: "high" | "low";
      attempts: number;
      take: "best" | "sum" | "average";
      award: Award;
    }
  | { kind: "placing"; award: Extract<Award, { kind: "places" }> }
  | {
      kind: "tournament";
      win: number;
      draw: number;
      loss: number;
      /** Bonus for finishing 1st, 2nd, 3rd... overall. */
      table: number[];
      /** Best possible score. Worked out from the fixtures when absent. */
      max?: number;
    };

export interface Activity {
  number: string;
  name: string;
  sectionId?: Id | null;
  order: number;
  status: "draft" | "open" | "locked";
  instructions?: string;
  location?: string;
  opens?: string;
  closes?: string;
  /** Empty or absent: every division takes part. */
  divisionIds?: Id[];
  /** Points this activity contributes at full marks. Absent: same as its maximum. */
  worth?: number | null;
  round?: "none" | "nearest" | "up" | "down";
  /** Several judges mark independently and the average counts. */
  panel?: boolean;
  /** Who competes against whom when places are worked out. */
  rankWithin?: "all" | "division";
  scoring: Scoring;
}

export interface TrophySource {
  type: "all" | "section" | "activity";
  id?: Id;
  /** Percentage share, used when the trophy mode is "weighted". */
  weight?: number;
}

export interface Trophy {
  name: string;
  order: number;
  description?: string;
  /** Only teams in this division compete. */
  divisionId?: Id | null;
  mode: "sum" | "weighted";
  sources: TrophySource[];
  /** Deduct competition-wide penalties from this trophy. */
  penalties: boolean;
  /** Compared in order when totals are equal. */
  tieBreakers?: TrophySource[];
  /** How many places are awarded. */
  places: number;
  overall?: boolean;
}

export type Outcome = "dns" | "dnf" | "dq" | "excused";

export interface ScoreCell {
  /** null clears the mark. */
  v: number | null;
}

export interface Sheet {
  status: "open" | "done" | "verified";
  outcome?: Outcome | null;
  /** Marks lost on this activity only. */
  penalty?: number;
  penaltyReason?: string;
  /** Total typed straight from a paper sheet. Takes the place of the individual marks. */
  total?: number | null;
  comment?: string;
}

export interface Match {
  stage: "pool" | "knockout";
  pool?: string;
  /** Knockout: 1 = final, 2 = semi-final, 4 = quarter-final, 0 = third-place play-off. */
  round?: number;
  order: number;
  a?: Id | null;
  b?: Id | null;
  sa?: number | null;
  sb?: number | null;
  result?: "a" | "b" | "draw" | null;
  /** Side that did not show up. */
  forfeit?: "a" | "b" | null;
  court?: string;
  time?: string;
}

export interface Penalty {
  teamId: Id;
  points: number;
  reason: string;
}

export const ROLES = ["owner", "admin", "scorer", "head", "judge", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export interface Member {
  name: string;
  username: string;
  role: Role;
  /** What a judge marks or a department head runs. "*" for everything, an activity id, or "s:<section id>". */
  activities?: string[];
  active: boolean;
  /** An administrator of the website who looked in. Only the website adds or removes these. */
  site?: boolean;
}

export interface Cred {
  salt: string;
  iterations: number;
  hash: string;
  /** SHA-256 of the secret inside a QR badge. */
  badge?: string | null;
}

export interface SignedIn {
  member: Id;
  label: string;
  /** The account on the website this was opened with, which can also end it. */
  account?: Id;
}

/** A frozen copy of the results that anyone with the link may see. */
export interface PublishedResults {
  at: number;
  comp: Pick<CompSettings, "name" | "theme" | "venue" | "startDate" | "endDate" | "accent" | "decimals" | "footnote">;
  trophies: {
    name: string;
    description?: string;
    division?: string;
    /** Of the section it is for, if it is for one. */
    colour?: string;
    icon?: string;
    max: number;
    rows: { place: number; number: string; team: string; total: number }[];
  }[];
}

export interface EntityData {
  comp: CompSettings;
  division: Division;
  team: Team;
  section: Section;
  activity: Activity;
  trophy: Trophy;
  score: ScoreCell;
  sheet: Sheet;
  match: Match;
  penalty: Penalty;
  member: Member;
  cred: Cred;
  session: SignedIn;
  published: PublishedResults;
}

/** One change. Immutable once written; its hlc is its identity. */
export interface TbEvent {
  hlc: string;
  entity: Entity;
  key: string;
  data: unknown;
  /** The version(s) the author was looking at. Two events sharing a parent are a conflict. */
  parents: string[];
  actor: Id;
  device: string;
  /** Wall clock on the author's device, for people to read. */
  at: number;
}

export interface Alternative {
  hlc: string;
  data: unknown;
  actor: Id;
  at: number;
}

/** Current version of one thing, folded from its events. `data` is null once deleted. */
export interface Doc<T = unknown> {
  entity: Entity;
  key: string;
  hlc: string;
  data: T | null;
  actor: Id;
  at: number;
  /** Independent versions that happen to agree with this one. */
  same?: string[];
  /** Independent versions that disagree: a conflict somebody has to settle. */
  alts?: Alternative[];
}

/** What a template file holds: the shape of a competition without teams, people or marks. */
export interface Template {
  format: "trophybase.template/1";
  id: string;
  name: string;
  summary: string;
  author?: string;
  tags?: string[];
  docs: { entity: Entity; key: string; data: unknown }[];
}
