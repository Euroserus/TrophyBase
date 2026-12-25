import { sectionColour, sectionIcon, sectionOfTrophy, type Activity, type CompState, type Role, type Section, type SectionIcon, type Trophy } from "@trophybase/core";
import {
  Anchor, Archive, ArrowDown, ArrowUp, Award, BookOpen, Calculator, Check, ChevronDown, ChevronLeft, ChevronRight, ChefHat, CircleAlert, CircleCheck,
  CircleHelp, ClipboardList, ClipboardPaste, Cloud, CloudCheck, CloudOff, CloudUpload, Coins, Compass, Copy, Download, Ellipsis, Eye, FileText, Flag,
  FolderOpen, Gavel, Globe, Hammer, HeartPulse, History, House, Info, KeyRound, LayoutTemplate, Layers, ListChecks, Lock, LockOpen, LogOut, Map, MapPin,
  Medal, Minus, Monitor, Moon, PenLine, Plus, Presentation, Printer, QrCode, RefreshCw, Ruler, Save, Scale, Scissors, Search, Settings, ShieldCheck,
  SlidersHorizontal, Smartphone, Spline, Star, Swords, Table, Tent, Theater, Timer, Trash, TreePine, TriangleAlert, Trophy as TrophyCup, User, UserPlus,
  Users, Volleyball, Wrench, X, type LucideIcon,
} from "lucide-react";

/** Icons by what they mean here. Look for one in this list before adding another: the same thing always has the same icon. */
const ICONS = {
  // Controls
  close: X, up: ArrowUp, down: ArrowDown, left: ChevronLeft, right: ChevronRight, open: ChevronDown, more: Ellipsis, minus: Minus, plus: Plus,
  check: Check, sliders: SlidersHorizontal, search: Search, save: Save, remove: Trash, copy: Copy, refresh: RefreshCw, help: CircleHelp,
  // How things are
  good: CircleCheck, warn: TriangleAlert, bad: CircleAlert, info: Info, lock: Lock, unlock: LockOpen, verified: ShieldCheck,
  synced: CloudCheck, sending: CloudUpload, offline: CloudOff,
  // Places in the app
  home: House, score: PenLine, progress: ListChecks, results: TrophyCup, setup: Settings, people: Users, print: Printer, backup: Archive,
  details: FileText, teams: Flag, activities: ClipboardList, trophy: TrophyCup, template: LayoutTemplate, rules: Scale, divisions: Layers,
  // Things people do
  addPerson: UserPlus, badge: QrCode, paste: ClipboardPaste, download: Download, file: FolderOpen, publish: Globe, present: Presentation, penalty: Gavel,
  history: History, table: Table, signIn: KeyRound, signOut: LogOut, user: User, repair: Wrench, see: Eye,
  // Devices
  phone: Smartphone, pc: Monitor, cloud: Cloud, time: Timer, place: MapPin,
  // How an activity is marked
  criteria: ListChecks, measure: Ruler, timed: Timer, placing: Medal, tournament: Swords, points: Coins, sum: Calculator, award: Award,
  // Sections
  flag: Flag, tent: Tent, compass: Compass, hammer: Hammer, cooking: ChefHat, craft: Scissors, clipboard: ClipboardList, timer: Timer, ball: Volleyball,
  knot: Spline, boat: Anchor, moon: Moon, book: BookOpen, heart: HeartPulse, costume: Theater, map: Map, tree: TreePine, star: Star,
} satisfies Record<string, LucideIcon> & Record<SectionIcon, LucideIcon>;

export type IconName = keyof typeof ICONS;

/** Only a picture: whatever it stands beside or in must say the same in words. */
export function Icon({ name }: { name: IconName }) {
  const Drawn = ICONS[name];
  return <Drawn className="icon" aria-hidden />;
}

export const ROLE_ICONS: Record<Role, IconName> = { owner: "star", admin: "setup", scorer: "table", head: "divisions", judge: "score", viewer: "see" };

export const kindIcon = ({ scoring: s }: Pick<Activity, "scoring">): IconName => (s.kind === "measure" && s.unit === "time" ? "timed" : s.kind);

/** Gives whatever is inside the colour of a section, as --tone. */
export const toned = (s: Pick<Section, "order" | "colour"> | null | undefined) => (s ? { "data-tone": sectionColour(s) } : {});

/** The sign of a section: its icon on its colour. */
export function SectionMark({ section, small }: { section: Section | null | undefined; small?: boolean }) {
  if (!section) return null;
  return (
    <span className={`mark ${small ? "mark-small" : ""}`} {...toned(section)} title={section.name}>
      <Icon name={sectionIcon(section)} />
    </span>
  );
}

/** A trophy wears the sign of its section, or a cup when it is about more than one. */
export function TrophyMark({ state, trophy, small }: { state: CompState; trophy: Trophy; small?: boolean }) {
  const section = sectionOfTrophy(state, trophy);
  if (section) return <SectionMark section={section} small={small} />;
  return (
    <span className={`mark ${small ? "mark-small" : ""}`}>
      <Icon name="trophy" />
    </span>
  );
}

export const sectionOf = (state: CompState, a: Pick<Activity, "sectionId">) => state.sections.find((s) => s.id === a.sectionId);
