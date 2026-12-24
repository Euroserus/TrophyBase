import type { Alternative, Doc, TbEvent } from "./types.ts";

/** JSON with sorted keys, so equal values compare equal whatever order they were built in. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export type Version = Pick<TbEvent, "hlc" | "data" | "parents" | "actor" | "at">;

/**
 * Reduce every event for one key to its current document. The answer depends only on the set of
 * events, never on the order they arrived, so every node ends up agreeing.
 */
export function foldKey(entity: Doc["entity"], key: string, events: readonly Version[]): Doc | null {
  if (!events.length) return null;
  const newestFirst = [...events].sort((a, b) => (a.hlc < b.hlc ? 1 : a.hlc > b.hlc ? -1 : 0));
  const replaced = new Set(events.flatMap((e) => e.parents));
  const heads = newestFirst.filter((e) => !replaced.has(e.hlc));
  // Honest clients cannot make a cycle of parents, but a bad event must not make a mark vanish.
  const winner = heads[0] ?? newestFirst[0]!;
  const value = canonical(winner.data);
  const same: string[] = [];
  const alts: Alternative[] = [];
  for (const e of heads.slice(1)) {
    if (canonical(e.data) === value) same.push(e.hlc);
    else alts.push({ hlc: e.hlc, data: e.data ?? null, actor: e.actor, at: e.at });
  }
  return {
    entity,
    key,
    hlc: winner.hlc,
    data: winner.data ?? null,
    actor: winner.actor,
    at: winner.at,
    ...(same.length ? { same } : {}),
    ...(alts.length ? { alts } : {}),
  };
}

/** Versions an edit replaces. Pass `resolve` when the author has seen and settled a conflict. */
export function parentsFor(doc: Doc | undefined, resolve = false): string[] {
  if (!doc) return [];
  const agreed = [doc.hlc, ...(doc.same ?? [])];
  return resolve ? [...agreed, ...(doc.alts ?? []).map((a) => a.hlc)] : agreed;
}
