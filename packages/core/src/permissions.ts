import { ROLES } from "./types.ts";
import type { Entity, Id, Member, Role } from "./types.ts";

/**
 * Who may do what. The phones use this to hide buttons; both servers enforce it on every change.
 * crates/hub/src/permissions.rs is the same table in Rust, and tests/conformance.test.ts runs the
 * same cases against both.
 */

const RANK: Record<Role, number> = { owner: 5, admin: 4, scorer: 3, head: 2, judge: 1, viewer: 0 };
export const atLeast = (role: Role, needed: Role) => RANK[role] >= RANK[needed];

export const ROLE_LABELS: Record<Role, { name: string; can: string }> = {
  owner: { name: "Owner", can: "Everything, including choosing admins and linking the scoring PC" },
  admin: { name: "Admin", can: "See and change everything, except who the owners and admins are" },
  scorer: { name: "Scorer", can: "Capture marks for any activity and settle conflicts" },
  head: { name: "Department head", can: "Manage the judges and marks of their own departments" },
  judge: { name: "Judge", can: "Mark only the activities assigned to them" },
  viewer: { name: "Viewer", can: "See everything, change nothing" },
};

/** Never leaves the servers, not even for an owner. */
export const SECRET_ENTITIES: readonly Entity[] = ["cred", "session"];

/** Roles somebody may hand out or take away. */
export function manageableRoles(role: Role): Role[] {
  if (role === "owner") return [...ROLES];
  if (role === "admin") return ["scorer", "head", "judge", "viewer"];
  if (role === "head") return ["judge"];
  return [];
}

/** Roles that only reach the activities they were given. */
export const isScoped = (role: Role) => role === "head" || role === "judge";

/**
 * Which of these assignments a department head has no say over. A judge who also marks elsewhere stays
 * assigned there, and only an admin may change their name or how they sign in.
 */
export function beyondHead(head: Pick<Member, "role" | "activities">, scope: ReadonlySet<Id>, given: readonly string[] = []): string[] {
  const own = head.activities ?? [];
  if (head.role !== "head" || own.includes("*")) return [];
  return given.filter((g) => !own.includes(g) && !scope.has(g));
}

export interface WriteContext {
  member: Pick<Member, "role"> & { id: Id };
  /** Activities this member may mark, or runs as a department head. */
  scope: ReadonlySet<Id>;
  frozen: boolean;
  activityStatus: (id: Id) => "draft" | "open" | "locked" | undefined;
  sheetVerified: (key: string) => boolean;
}

export interface WriteRequest {
  entity: Entity;
  key: string;
  actor: Id;
  data: unknown;
}

const SHAPES: Partial<Record<Entity, RegExp>> = {
  comp: /^main$/,
  published: /^results$/,
  score: /^[\w-]+\/[\w-]+\/[\w-]+(\/[\w-]+)?$/,
  sheet: /^[\w-]+\/[\w-]+$/,
  match: /^[\w-]+\/[\w-]+$/,
};
const PLAIN = /^[\w-]{1,64}$/;

/** Returns the reason a change is refused, or null when it is allowed. */
export function refuse(ctx: WriteContext, w: WriteRequest): string | null {
  const { role, id } = ctx.member;
  if (w.key.length > 256 || !(SHAPES[w.entity] ?? PLAIN).test(w.key)) return "bad-key";
  switch (w.entity) {
    case "member":
    case "cred":
    case "session":
      return "use-members-api";
    case "comp":
    case "division":
    case "team":
    case "section":
    case "activity":
    case "trophy":
    case "published":
      return atLeast(role, "admin") ? null : "not-allowed";
    case "penalty":
      if (!atLeast(role, "scorer")) return "not-allowed";
      return ctx.frozen && !atLeast(role, "admin") ? "frozen" : null;
    case "score":
    case "sheet":
    case "match": {
      if (!atLeast(role, "judge")) return "not-allowed";
      if (atLeast(role, "admin")) return null;
      if (ctx.frozen) return "frozen";
      const [activity, team, , judge] = w.key.split("/") as [string, string, string?, string?];
      const status = ctx.activityStatus(activity);
      if (status === undefined) return "unknown-activity";
      if (status === "locked") return "locked";
      if (role === "scorer") return null;
      if (role === "head") return ctx.scope.has(activity) ? null : "not-assigned";
      if (w.actor !== id) return "not-yours";
      if (!ctx.scope.has(activity)) return "not-assigned";
      if (judge && judge !== id) return "not-yours";
      if (w.entity !== "match" && ctx.sheetVerified(`${activity}/${team}`)) return "verified";
      if (w.entity === "sheet" && (w.data as { status?: string } | null)?.status === "verified") return "not-allowed";
      return null;
    }
    default:
      return "bad-entity";
  }
}

export const REASONS: Record<string, string> = {
  "bad-key": "This change was not in a form the server understands.",
  "bad-entity": "This change was not in a form the server understands.",
  "bad-event": "This change was not in a form the server understands.",
  "too-big": "This change is too large.",
  "use-members-api": "People can only be changed on the People page.",
  "not-allowed": "Your role does not allow this change.",
  "not-assigned": "You are not assigned to this activity.",
  "not-yours": "This was captured by somebody else.",
  "unknown-activity": "This activity no longer exists.",
  frozen: "Marks were frozen before this arrived.",
  locked: "The activity was locked before this arrived.",
  verified: "The sheet was already verified by a scorer.",
};

/** What a member may read. Judges and department heads see only their own activities unless the competition says otherwise. */
export function canRead(
  member: Pick<Member, "role">,
  scope: ReadonlySet<Id>,
  judgesSeeResults: boolean,
  entity: Entity,
  key: string,
): boolean {
  if (SECRET_ENTITIES.includes(entity)) return false;
  if (!isScoped(member.role) || judgesSeeResults) return true;
  if (entity === "score" || entity === "sheet" || entity === "match") return scope.has(key.slice(0, key.indexOf("/")));
  return entity !== "penalty" && entity !== "published";
}
