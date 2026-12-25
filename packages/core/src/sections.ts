import type { CompState, WithId } from "./state.ts";
import type { Section, Trophy } from "./types.ts";

/** Names of colours, not the colours themselves: every screen has a light and a dark version of each. */
export const SECTION_COLOURS = ["blue", "orange", "teal", "pink", "gold", "indigo", "leaf", "brown", "sky", "berry", "slate", "plum"] as const;
export type SectionColour = (typeof SECTION_COLOURS)[number];

export const SECTION_ICONS = ["flag", "tent", "compass", "hammer", "cooking", "craft", "clipboard", "timer", "ball", "knot", "boat", "moon", "book", "heart", "costume", "map", "tree", "star"] as const;
export type SectionIcon = (typeof SECTION_ICONS)[number];

/** Until somebody chooses, sections take the colours in turn. */
export const sectionColour = (s: Pick<Section, "order" | "colour">): SectionColour =>
  SECTION_COLOURS.find((c) => c === s.colour) ?? SECTION_COLOURS[(Math.max(1, Math.round(s.order) || 1) - 1) % SECTION_COLOURS.length]!;

/** For a new section: one that nobody has yet, while there are any. */
export const freeColour = (taken: Iterable<Pick<Section, "order" | "colour">>): SectionColour => {
  const used = [...taken].map(sectionColour);
  return SECTION_COLOURS.find((c) => !used.includes(c)) ?? SECTION_COLOURS[used.length % SECTION_COLOURS.length]!;
};

const GUESSES: [RegExp, SectionIcon][] = [
  [/admin|paper|inspection|general/i, "clipboard"],
  [/night/i, "moon"],
  [/camp ?site|camping|tent/i, "tent"],
  [/meal|cook|food|menu|galley/i, "cooking"],
  [/\bstas?\b|craft|spare time/i, "craft"],
  [/construct|build|pioneer/i, "hammer"],
  [/race|relay|\brun|obstacle|cross.?country/i, "timer"],
  [/raft|boat|sail|water|swim/i, "boat"],
  [/tournament|ball|sport|game/i, "ball"],
  [/knot|rope|lash/i, "knot"],
  [/first aid|health/i, "heart"],
  [/theme|dress|costume|skit|play/i, "costume"],
  [/map|navigat/i, "map"],
  [/base|hike|trail|orient/i, "compass"],
  [/advance|test|quiz|knowledge/i, "book"],
  [/nature|tree|conserv/i, "tree"],
];

/** Until somebody chooses, the name decides. */
export const sectionIcon = (s: Pick<Section, "name" | "icon">): SectionIcon =>
  SECTION_ICONS.find((i) => i === s.icon) ?? GUESSES.find(([re]) => re.test(s.name))?.[1] ?? "flag";

/** The section a trophy is about, when everything that counts for it comes from one. */
export function sectionOfTrophy(state: Pick<CompState, "sections" | "activities">, trophy: Pick<Trophy, "sources">): WithId<Section> | undefined {
  const ids = new Set(trophy.sources.map((s) => (s.type === "section" ? s.id : s.type === "activity" ? state.activities.find((a) => a.id === s.id)?.sectionId : null)));
  return ids.size === 1 ? state.sections.find((s) => ids.has(s.id)) : undefined;
}
