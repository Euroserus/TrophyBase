import { randomId } from "../hlc.ts";
import { atLeast, manageableRoles, SECRET_ENTITIES } from "../permissions.ts";
import {
  CODE_PATTERN,
  MIN_PASSWORD,
  SYNC_PULL_LIMIT,
  SYNC_PUSH_LIMIT,
  USERNAME_PATTERN,
} from "../protocol.ts";
import type {
  Backup,
  CreateRequest,
  LoginRequest,
  MemberRequest,
  MemberResponse,
  PublicPage,
  ReplicateRequest,
  Session,
  SyncRequest,
} from "../protocol.ts";
import { CONFIG_ENTITIES, ROLES } from "../types.ts";
import type { Cred, Entity, Id, Member, PublishedResults, Role } from "../types.ts";
import { bearer, HttpError, json, readBody } from "./http.ts";
import { checkPassword, hashPassword, hex, sameText, sha256 } from "./secrets.ts";
import type { CompStore } from "./store.ts";

const WRONG_LOGIN = () => new HttpError(401, "wrong-login", "That name and password do not match.");
const newToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));

export function checkCreate(r: CreateRequest): void {
  if (typeof r?.name !== "string" || !r.name.trim()) throw new HttpError(400, "bad-name", "Give the competition a name.");
  checkCode(r.code);
  if (!Array.isArray(r.docs) || r.docs.some((d) => !CONFIG_ENTITIES.includes(d?.entity) || typeof d.key !== "string")) {
    throw new HttpError(400, "bad-docs", "The template could not be read.");
  }
  if (!r.owner?.name?.trim()) throw new HttpError(400, "bad-name", "Enter your own name.");
  checkUsername(r.owner.username);
  checkNewPassword(r.owner.password);
}

export function checkCode(code: unknown): void {
  if (typeof code !== "string" || !CODE_PATTERN.test(code)) {
    throw new HttpError(400, "bad-code", "The competition code must be 3 to 12 letters and digits.");
  }
}

function checkUsername(name: unknown): void {
  if (typeof name !== "string" || !USERNAME_PATTERN.test(name)) {
    throw new HttpError(400, "bad-username", "Usernames are 2 to 32 lower-case letters, digits, dots or dashes.");
  }
}

function checkNewPassword(p: unknown): void {
  if (typeof p !== "string" || p.length < MIN_PASSWORD || p.length > 200) {
    throw new HttpError(400, "bad-password", `The password needs at least ${MIN_PASSWORD} characters.`);
  }
}

export async function createComp(store: CompStore, compId: string, r: CreateRequest): Promise<Session> {
  const secret = await hashPassword(r.owner.password);
  store.init(compId, r.code);
  const ownerId = randomId();
  store.write("member", ownerId, { name: r.owner.name.trim(), username: r.owner.username, role: "owner", active: true }, ownerId);
  store.write("cred", ownerId, { ...secret, badge: null } satisfies Cred, ownerId);
  for (const d of r.docs) {
    const data = d.entity === "comp" ? { ...(d.data as object), name: r.name.trim() } : d.data;
    store.write(d.entity, d.key, data, ownerId);
  }
  if (!r.docs.some((d) => d.entity === "comp")) {
    store.write("comp", "main", { ...store.settings(), name: r.name.trim() }, ownerId);
  }
  return startSession(store, ownerId, "Created here");
}

/**
 * A session for the account that put this competition here, as the owner it was then. Null when that
 * person is no owner any more: being removed must hold, whatever door they come in by.
 */
export async function openAsOwner(store: CompStore, owner: Id, account: Id): Promise<Session | null> {
  return store.access(owner)?.me.role === "owner" ? startSession(store, owner, "Opened from the account page", account) : null;
}

async function startSession(store: CompStore, memberId: string, label: string, account?: Id): Promise<Session> {
  const token = newToken();
  store.addSession(await sha256(token), memberId, label, account);
  const access = store.access(memberId)!;
  return { token, compId: store.meta("id")!, code: store.meta("code")!, name: access.settings.name, me: access.me };
}

/** A new key that lets a scoring PC exchange full history with this copy. */
export async function linkHub(store: CompStore, label: string): Promise<{ token: string }> {
  const token = newToken();
  store.addHub(await sha256(token), label);
  return { token };
}

async function login(store: CompStore, r: LoginRequest): Promise<Session> {
  const label = typeof r.label === "string" ? r.label : "";
  if ("secret" in r) {
    const cred = store.doc<Cred>("cred", String(r.memberId))?.data;
    const given = await sha256(String(r.secret));
    if (!cred?.badge || !sameText(cred.badge, given) || !store.access(r.memberId)) {
      throw new HttpError(401, "wrong-login", "This badge no longer works. Ask for a new one.");
    }
    return startSession(store, r.memberId, label);
  }
  const username = String(r.username ?? "").trim().toLowerCase();
  const found = store.docsOf<Member>("member").filter((d) => d.data?.active && d.data.username === username);
  if (!found.length) {
    await hashPassword(String(r.password)); // same delay, so names cannot be guessed by timing
    throw WRONG_LOGIN();
  }
  const wait = store.lockedFor(username);
  if (wait > 0) {
    throw new HttpError(429, "locked-out", `Too many tries. Wait ${Math.ceil(wait / 1000)} seconds, or use a QR badge.`);
  }
  store.loginFailed(username); // counted before checking, so parallel guesses gain nothing
  for (const d of found) {
    const cred = store.doc<Cred>("cred", d.key)?.data;
    if (cred && (await checkPassword(String(r.password), cred))) {
      store.loginWorked(username);
      return startSession(store, d.key, label);
    }
  }
  throw WRONG_LOGIN();
}

async function saveMember(store: CompStore, by: { id: string; role: Role }, r: MemberRequest): Promise<MemberResponse> {
  const username = String(r.username ?? "").trim().toLowerCase();
  const name = String(r.name ?? "").trim();
  if (!name) throw new HttpError(400, "bad-name", "Enter a name.");
  checkUsername(username);
  if (!ROLES.includes(r.role)) throw new HttpError(400, "bad-role", "Choose a role.");
  if (r.password != null) checkNewPassword(r.password);

  const allowed = manageableRoles(by.role);
  const existing = r.id ? store.doc<Member>("member", r.id)?.data : null;
  if (r.id && !existing) throw new HttpError(404, "no-member", "That person no longer exists.");
  if (!allowed.includes(r.role) || (existing && !allowed.includes(existing.role))) {
    throw new HttpError(403, "not-allowed", "Only an owner can change owners and admins.");
  }
  const others = store.docsOf<Member>("member").filter((d) => d.key !== r.id && d.data);
  if (others.some((d) => d.data!.active && d.data!.username === username)) {
    throw new HttpError(409, "username-taken", `The username "${username}" is already in use.`);
  }
  if (existing?.role === "owner" && (r.role !== "owner" || !r.active)) {
    if (!others.some((d) => d.data!.active && d.data!.role === "owner")) {
      throw new HttpError(409, "last-owner", "Make somebody else an owner first.");
    }
  }

  const id = r.id ?? randomId();
  const secret = r.password != null ? await hashPassword(r.password) : null;
  const badgeSecret = r.badge ? hex(crypto.getRandomValues(new Uint8Array(16))) : undefined;
  const badgeHash = badgeSecret ? await sha256(badgeSecret) : undefined;
  const member: Member = {
    name,
    username,
    role: r.role,
    active: r.active !== false,
    ...(r.role === "judge" ? { activities: (r.activities ?? []).map(String) } : {}),
  };
  if (JSON.stringify(member) !== JSON.stringify(existing)) store.write("member", id, member, by.id);
  if (secret || badgeHash) {
    const old = store.doc<Cred>("cred", id)?.data ?? { salt: "", iterations: 0, hash: "", badge: null };
    store.write("cred", id, { ...old, ...secret, ...(badgeHash ? { badge: badgeHash } : {}) }, by.id);
  }
  if (existing && (secret || !member.active)) store.endSessionsOf(id, by.id);
  return { id, badgeSecret };
}

/** Everything under /api/c/:id. `changed` is called whenever others should be told to sync. */
export async function handleComp(
  store: CompStore,
  request: Request,
  action: string,
  changed: () => void,
): Promise<Response> {
  if (!store.exists()) throw new HttpError(404, "no-comp", "No competition here uses that code.");
  const url = new URL(request.url);

  if (action === "login" && request.method === "POST") return json(await login(store, await readBody(request)));
  if (action === "public" && request.method === "GET") {
    return json({
      name: store.settings().name,
      results: store.doc<PublishedResults>("published", "results")?.data ?? null,
    } satisfies PublicPage);
  }

  const tokenHash = await sha256(bearer(request));
  const session = store.session(tokenHash);
  if (!session) throw new HttpError(401, "signed-out", "Sign in again to continue.");

  if (session.kind === "hub") {
    if (action !== "replicate" || request.method !== "POST") throw new HttpError(403, "not-allowed", "Not allowed.");
    const r = await readBody<ReplicateRequest>(request);
    if (!Array.isArray(r.events) || r.events.length > SYNC_PULL_LIMIT) throw new HttpError(400, "bad-batch", "Too many changes at once.");
    const before = store.maxSeq();
    const answer = store.replicate(String(r.cursor ?? ""), r.events);
    if (store.maxSeq() !== before) changed();
    return json(answer);
  }

  const access = store.access(session.member);
  if (!access) {
    store.endSession(tokenHash, session.member);
    throw new HttpError(401, "signed-out", "This account is no longer active.");
  }
  const { me } = access;
  const need = (role: Role) => {
    if (!atLeast(me.role, role)) throw new HttpError(403, "not-allowed", "Your role does not allow this.");
  };

  switch (`${request.method} ${action}`) {
    case "POST sync": {
      const r = await readBody<SyncRequest>(request);
      if (!Array.isArray(r.events) || r.events.length > SYNC_PUSH_LIMIT) {
        throw new HttpError(400, "bad-batch", "Too many changes at once.");
      }
      const before = store.maxSeq();
      const answer = store.sync(me.id, String(r.cursor ?? ""), r.events);
      if (store.maxSeq() !== before) changed();
      if (!answer) throw new HttpError(401, "signed-out", "This account is no longer active.");
      return json(answer);
    }
    case "GET history": {
      const entity = url.searchParams.get("entity") as Entity;
      need(entity === "member" ? "admin" : "scorer");
      if (SECRET_ENTITIES.includes(entity)) throw new HttpError(403, "not-allowed", "Not allowed.");
      return json(store.history(entity, url.searchParams.get("key") ?? ""));
    }
    case "GET recent":
      need("scorer");
      return json(store.recent(Math.min(500, Number(url.searchParams.get("limit")) || 100)));
    case "GET quarantine":
      need("admin");
      return json(store.quarantined());
    case "POST quarantine": {
      need("admin");
      const r = await readBody<{ hlc: string; accept: boolean }>(request);
      if (!store.settleQuarantine(String(r.hlc), r.accept === true, me.id)) {
        throw new HttpError(404, "gone", "Somebody already dealt with this one.");
      }
      changed();
      return json({ ok: true });
    }
    case "POST members": {
      need("admin");
      const answer = await saveMember(store, me, await readBody<MemberRequest>(request));
      changed();
      return json(answer);
    }
    case "POST password": {
      const r = await readBody<{ password: string }>(request);
      checkNewPassword(r.password);
      const secret = await hashPassword(r.password);
      const old = store.doc<Cred>("cred", me.id)?.data;
      store.write("cred", me.id, { badge: null, ...old, ...secret }, me.id);
      changed();
      return json({ ok: true });
    }
    case "POST logout":
      store.endSession(tokenHash, me.id);
      return json({ ok: true });
    case "POST hubs": {
      need("owner");
      const r = await readBody<{ label?: string }>(request);
      return json(await linkHub(store, String(r.label ?? "Scoring PC")));
    }
    case "GET backup": {
      need("admin");
      return json({
        format: "trophybase.backup/1",
        compId: store.meta("id")!,
        code: store.meta("code")!,
        name: access.settings.name,
        exportedAt: Date.now(),
        // Password hashes stay on the servers; only an owner's backup may restore sign-ins.
        events: store.allEvents().filter((e) => me.role === "owner" || !SECRET_ENTITIES.includes(e.entity)),
      } satisfies Backup);
    }
    default:
      throw new HttpError(404, "not-found", "Nothing here.");
  }
}
