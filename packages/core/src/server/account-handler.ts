import { MIN_ACCOUNT_PASSWORD, safePath } from "../account.ts";
import type { AccountState, AccountStatus, AdminAccount, AdminComp, DevicePoll, DeviceStart, OnlineComp } from "../account.ts";
import type { Session } from "../protocol.ts";
import type { Cred, Id } from "../types.ts";
import { called, MINUTE, PAIRING_LIFE, SESSION_LIFE } from "./accounts.ts";
import type { AccountRow, AccountStore, Bucket } from "./accounts.ts";
import { googlePerson, googleUrl, newFlow, packFlow, unpackFlow } from "./google.ts";
import type { GoogleConfig } from "./google.ts";
import { HttpError, json } from "./http.ts";
import { checkPassword, hashPassword, hex, sameText, sha256 } from "./secrets.ts";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** What accounts need from the rest of the server. */
export interface AccountServices {
  /** Where the request came from, for slowing down guesses. */
  ip: string;
  setupKey?: string;
  /** For the whole server in an hour. */
  limits?: { signups?: number; pcs?: number };
  google?: GoogleConfig;
  mail?: (mail: Mail) => Promise<void>;
  /** Keep working on something after the answer has gone out. */
  later(work: Promise<unknown>): void;
  comps: {
    list(account?: Id): Promise<(OnlineComp & { account: Id | null })[]>;
    counts(): Promise<Record<Id, number>>;
    /** As the owner who put it here. Null when that person is no owner there any more, or not yet. */
    open(id: Id, account: Id): Promise<Session | null>;
    /** For an administrator, with an owner's rights. Null when there is no such competition. */
    enter(id: Id, admin: { id: Id; name: string }): Promise<Session | null>;
    remove(id: Id): Promise<void>;
    /**
     * Work off what the store owes: end the sessions that `open` and `enter` made for these accounts, and
     * put out of every competition whoever is no administrator any more.
     */
    settle(): Promise<void>;
  };
}

const TOKEN = /^[0-9a-f]{64}$/;
/** Plain ASCII only: some other letters turn into these when lowercased, and would pass for them. */
const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** For short codes. No vowels, so they never spell anything. */
const LETTERS = "BCDFGHJKLMNPQRSTVWXZ";
const POLL_SECONDS = 3;
const MAX_BODY = 16 * 1024;

const newToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const signedOut = () => new HttpError(401, "signed-out", "Sign in to your account first.");
const blocked = () => new HttpError(403, "blocked", "This account has been blocked. Ask an administrator of this server.");
const noAccount = () => new HttpError(404, "no-account", "That account no longer exists.");
const badLink = () => new HttpError(400, "bad-link", "This link no longer works. Ask for a new one.");
const cred = (pass: string): Cred => ({ ...JSON.parse(pass), badge: null });

export function normalEmail(given: unknown): string | null {
  const email = String(given ?? "").trim();
  // Checked before lowercasing: a Kelvin sign, for one, would become a k.
  if (!/^[\x21-\x7e]{3,254}$/.test(email)) return null;
  const lower = email.toLowerCase();
  return EMAIL.test(lower) ? lower : null;
}

/**
 * Where a try is counted. Whoever has one IPv6 address has billions, so it is their network: the /64
 * of one connection, and more loosely the /48 that a provider hands to one customer.
 */
export function places(what: string, ip: string): Bucket[] {
  if (!ip.includes(":") || ip.includes(".")) return [[`${what}:${ip}`, 20]];
  const [head = "", tail] = ip.split("::");
  const left = head.split(":").filter(Boolean);
  const right = (tail ?? "").split(":").filter(Boolean);
  const all = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  const groups = all.map((g) => g.replace(/^0+(?=.)/, "").toLowerCase());
  return [
    [`${what}:${groups.slice(0, 4).join(":")}::/64`, 20],
    [`${what}:${groups.slice(0, 3).join(":")}::/48`, 100],
  ];
}

function line(given: unknown, max: number, what: string): string {
  const text = String(given ?? "").replace(/[\s\x00-\x1f\x7f]+/g, " ").trim();
  if (text.length > max) throw new HttpError(400, "too-long", `${what} can be at most ${max} characters.`);
  return text;
}
function personName(given: unknown): string {
  const name = line(given, 80, "The name");
  if (!name) throw new HttpError(400, "bad-name", "Enter your name.");
  return name;
}
const about = (given: unknown) => line(given, 300, "This");

/** What a PC calls itself. Anybody can send one, so there is no room in it for a message. */
export function computerName(given: unknown): string {
  return String(given ?? "").replace(/[^A-Za-z0-9 .-]+/g, " ").replace(/ +/g, " ").trim().slice(0, 40).trim() || "Unnamed PC";
}

function newPassword(p: unknown): string {
  if (typeof p !== "string" || p.length < MIN_ACCOUNT_PASSWORD || p.length > 200) {
    throw new HttpError(400, "bad-password", `The password needs at least ${MIN_ACCOUNT_PASSWORD} characters, and at most 200.`);
  }
  return p;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new HttpError(413, "too-big", "That is too long.");
  if (!text) return {};
  // A form on another website can send text, but not this type.
  if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) {
    throw new HttpError(415, "not-json", "The request could not be read.");
  }
  try {
    const body = JSON.parse(text) as unknown;
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // Falls through to the refusal below.
  }
  throw new HttpError(400, "bad-json", "The request could not be read.");
}

interface Caller {
  /** A browser on the website, or a scoring PC that was linked. */
  kind: "browser" | "device";
  hash: string | null;
}

/** On https the prefix makes browsers refuse a cookie planted by a subdomain or over plain http. */
const cookieName = (url: URL, name: string) => `${url.protocol === "https:" ? "__Host-" : ""}${name}`;

function cookie(request: Request, url: URL, name: string): string | null {
  const wanted = `${cookieName(url, name)}=`;
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    if (part.trim().startsWith(wanted)) return part.trim().slice(wanted.length);
  }
  return null;
}
const setCookie = (url: URL, name: string, value: string, ms: number) =>
  `${cookieName(url, name)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(ms / 1000)}${url.protocol === "https:" ? "; Secure" : ""}`;

async function callerOf(request: Request, url: URL): Promise<Caller> {
  const header = request.headers.get("authorization");
  // A PC's token always wins, so a request with one is never helped by a cookie.
  const token = header === null ? cookie(request, url, "tb") : header.replace(/^Bearer /, "");
  return { kind: header === null ? "browser" : "device", hash: token && TOKEN.test(token) ? await sha256(token) : null };
}

/** Passwords must not travel in the open, nor cookies without `Secure`, except on this very PC. */
const isPrivate = (url: URL) => url.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

/** Another website can make a browser send our cookie, but not hide where the request came from. */
function checkOrigin(request: Request, url: URL): void {
  if (!isPrivate(url)) throw new HttpError(403, "insecure", "Open this site with https:// to use an account.");
  if (request.headers.get("origin") !== url.origin) throw new HttpError(403, "bad-origin", "This has to be done on the website itself.");
}

/** Whoever may put a competition on this server. Throws for everybody else. */
export async function mayCreate(store: AccountStore, request: Request): Promise<Id> {
  const url = new URL(request.url);
  const caller = await callerOf(request, url);
  if (caller.kind === "browser" && caller.hash) checkOrigin(request, url);
  const account = caller.hash && (caller.kind === "browser" ? store.session(caller.hash)?.account : store.device(caller.hash));
  if (!account) {
    throw new HttpError(401, "account-needed", "Putting a competition on this server needs an account. Sign in, or link this PC to your account.");
  }
  needApproval(account);
  return account.id;
}

function needApproval(account: AccountRow): void {
  if (account.status === "blocked") throw blocked();
  if (account.status !== "approved") {
    throw new HttpError(403, "not-approved", "Your account is waiting for an administrator to approve it.");
  }
}

/** Everything under /api/account and /api/admin. The table is in docs/accounts.md. */
export async function handleAccount(store: AccountStore, request: Request, s: AccountServices): Promise<Response> {
  const url = new URL(request.url);
  const [area, ...path] = url.pathname.slice("/api/".length).split("/").map(decodeURIComponent);
  const post = request.method === "POST";
  const action = `${request.method} ${path[0] ?? ""}`;
  const caller = await callerOf(request, url);

  // A scoring PC only calls these, and it is no browser that could be tricked.
  const fromPc = area === "account" && path[0] === "device" && (path[1] === "start" || path[1] === "poll");
  if (post && !fromPc && !(caller.kind === "device" && action === "POST signout")) checkOrigin(request, url);
  const body = post ? await readJson(request) : {};

  const cookies: string[] = [];
  const guess = places("guess", s.ip);
  const make = places("make", s.ip);
  const byEmail = (email: string | null): Bucket => [`email:${email ?? ""}`, 5];

  /** Looked up again after every wait, because it may have ended meanwhile. */
  const me = (): AccountRow | null => {
    if (!caller.hash || caller.kind !== "browser") return null;
    const session = store.session(caller.hash);
    if (session?.renewed) cookies.push(setCookie(url, "tb", cookie(request, url, "tb")!, SESSION_LIFE));
    return session?.account ?? null;
  };
  const need = (): AccountRow => {
    const account = me();
    if (!account) throw signedOut();
    return account;
  };
  const needAdmin = (): AccountRow => {
    const account = need();
    if (!account.admin || account.status !== "approved") throw new HttpError(403, "not-admin", "Only an administrator can do this.");
    return account;
  };

  const answer = (body: unknown): Response => {
    const r = json(body);
    for (const c of cookies) r.headers.append("set-cookie", c);
    return r;
  };
  const state = (account: AccountRow | null): Response =>
    answer({ account: account && store.show(account), methods: { google: !!s.google, mail: !!s.mail } } satisfies AccountState);
  const goTo = (path: string): Response => {
    const headers = new Headers({ location: path, "cache-control": "no-store" });
    for (const c of cookies) headers.append("set-cookie", c);
    return new Response(null, { status: 302, headers });
  };

  /** A new sign-in always gets a new token, and ends the one this browser had. */
  const signIn = (token: string, hash: string, account: Id): void => {
    if (caller.kind === "browser" && caller.hash) store.endSession(caller.hash);
    store.addSession(hash, account);
    cookies.push(setCookie(url, "tb", token, SESSION_LIFE));
  };
  const freshToken = async (): Promise<[string, string]> => {
    const token = newToken();
    return [token, await sha256(token)];
  };

  /** After the #, which browsers keep to themselves, so that the secret is in nobody's log. */
  const secretLink = (page: string, token: string): string => `${url.origin}/${page}#token=${token}`;

  /** Out of the competitions too, where this account opened them. What fails now is tried again later. */
  const leaveComps = (): Promise<void> => s.comps.settle().catch((e) => console.error("Could not end every session:", e));

  /** Emails never hold anything the person typed, or signing up would send strangers' words to anyone. */
  const send = async (kind: "reset" | "verify", account: AccountRow): Promise<void> => {
    try {
      const [token, hash] = await freshToken();
      store.addLink(hash, kind, account.id, null);
      await s.mail!({ to: account.email, ...letter(kind, secretLink(kind, token)) });
    } catch (e) {
      // The account is there either way; an administrator can make a link by hand.
      console.error(`Could not send the ${kind} email:`, (e as { code?: string })?.code ?? "", e);
    }
  };

  if (area === "admin") return answer(await admin());

  switch (action) {
    case "GET ":
      if (caller.kind === "device") return state(caller.hash ? store.device(caller.hash) : null);
      return state(me());

    case "POST signup": {
      const name = personName(body.name);
      const text = about(body.about);
      const email = normalEmail(body.email);
      if (!email) throw new HttpError(400, "bad-email", "That is not an email address.");
      const password = newPassword(body.password);
      store.attempt(...make);
      const taken = () => new HttpError(409, "email-taken", "There is already an account with that address. Sign in instead.");
      if (store.byEmail(email)) throw taken();
      store.oneOf("signup", s.limits?.signups ?? 60, "Very many people are signing up right now. Try again in a few minutes, or sign in with Google if that is offered.");
      const pass = JSON.stringify(await hashPassword(password));
      const [token, hash] = await freshToken();
      const account = store.add({ email, name, about: text, verified: 0, google: null, pass });
      if (!account) throw taken();
      signIn(token, hash, account.id);
      if (s.mail) s.later(send("verify", account));
      return state(store.get(account.id));
    }

    case "POST signin": {
      const email = normalEmail(body.email);
      const password = String(body.password ?? "");
      store.attempt(...guess, byEmail(email));
      const known = email ? store.byEmail(email) : null;
      // Without a password to check, spend the same time, so that addresses cannot be guessed.
      const right = known?.pass ? await checkPassword(password, cred(known.pass)) : (await hashPassword(password), false);
      const [token, hash] = await freshToken();
      const account = known && store.get(known.id);
      if (!right || !account || account.pass !== known.pass) {
        throw new HttpError(401, "wrong-login", "That email and password do not match.");
      }
      store.refund(...guess);
      store.forgive(byEmail(email));
      if (account.status === "blocked") throw blocked();
      signIn(token, hash, account.id);
      return state(store.get(account.id));
    }

    case "POST signout":
      if (caller.hash) {
        if (caller.kind === "device") store.endDevice(caller.hash);
        else store.endSession(caller.hash);
      }
      if (caller.kind === "browser") cookies.push(setCookie(url, "tb", "", 0));
      return answer({ ok: true });

    case "GET google":
      if (path[1] === "start") return googleStart();
      if (path[1] === "callback") return googleCallback();
      break;

    case "POST profile": {
      const fields = { name: personName(body.name), about: about(body.about) };
      return state(store.change(need().id, fields));
    }

    case "POST password": {
      const password = newPassword(body.password);
      const before = need();
      if (before.pass) {
        const tries = byEmail(before.email);
        store.attempt(...guess, tries);
        if (!(await checkPassword(String(body.current ?? ""), cred(before.pass)))) {
          throw new HttpError(403, "wrong-password", "That is not your current password.");
        }
        store.refund(...guess);
        store.forgive(tries);
      }
      const pass = JSON.stringify(await hashPassword(password));
      const [token, hash] = await freshToken();
      const now = need();
      if (now.pass !== before.pass) throw new HttpError(409, "changed", "The password was changed somewhere else just now.");
      store.dropLinks(now.id, "reset");
      store.endSessions(now.id);
      store.oweSignOut(now.id);
      const changed = store.change(now.id, { pass });
      // This browser goes on with a new token: somebody may have a copy of the old one.
      signIn(token, hash, now.id);
      await leaveComps();
      return state(changed);
    }

    case "POST forgot": {
      if (!s.mail) throw new HttpError(404, "no-mail", "This server cannot send emails. Ask an administrator for a link instead.");
      const email = normalEmail(body.email);
      if (!email) throw new HttpError(400, "bad-email", "That is not an email address.");
      store.attempt(...make, [`mail:${email}`, 3]);
      const account = store.byEmail(email);
      // A moment later, so that the answer takes as long as it does for an address nobody has.
      if (account && account.status !== "blocked") s.later(new Promise((ok) => setTimeout(ok, 50)).then(() => send("reset", account)));
      return answer({ ok: true });
    }

    case "POST reset": {
      const password = newPassword(body.password);
      store.attempt(...guess);
      const link = await sha256(String(body.token ?? ""));
      if (!store.link(link, "reset")) throw badLink();
      const pass = JSON.stringify(await hashPassword(password));
      const [token, hash] = await freshToken();
      // Asked again: the same link may have been used twice at once.
      const found = store.link(link, "reset");
      const account = found && store.get(found.account);
      if (!account) throw badLink();
      if (account.status === "blocked") throw blocked();
      store.refund(...guess);
      // Whoever had the old password is out, with any PC they linked.
      store.signOutEverywhere(account.id);
      store.change(account.id, { pass, ...(found.maker ? {} : { verified: 1 }) });
      store.forgive(byEmail(account.email));
      signIn(token, hash, account.id);
      const changed = store.get(account.id);
      await leaveComps();
      return state(changed);
    }

    case "POST verify": {
      store.attempt(...guess);
      const link = store.link(await sha256(String(body.token ?? "")), "verify");
      if (!link) throw badLink();
      store.refund(...guess);
      // Opening the email is not enough. Otherwise somebody could sign up with your address, you
      // would click the link, and their password would count as yours.
      const account = me();
      if (account?.id !== link.account) {
        throw new HttpError(401, "signed-out", "Sign in to the account with this address first, then open the link again.");
      }
      store.dropLinks(account.id, "verify");
      return state(store.change(account.id, { verified: 1 }));
    }

    case "POST setup": {
      if (!s.setupKey) throw new HttpError(403, "no-setup", "This server has no setup key.");
      const tries: Bucket = [`setup:${need().id}`, 5];
      store.attempt(...guess, tries);
      const right = sameText(await sha256(String(body.key ?? "").trim()), await sha256(s.setupKey.trim()));
      const account = need();
      if (!right) {
        store.note(account, "tried a wrong setup key");
        throw new HttpError(403, "wrong-key", "That is not the setup key of this server.");
      }
      store.refund(...guess);
      store.forgive(tries);
      store.note(account, "used the setup key to become an administrator");
      return state(store.change(account.id, { status: "approved", admin: 1, approved: account.approved ?? store.now() }));
    }

    case "GET comps": {
      const comps = await s.comps.list(need().id);
      return answer(comps.map(({ account: _, ...c }) => c) satisfies OnlineComp[]);
    }
    case "POST comps": {
      if (path[2] !== "open") break;
      const account = need();
      needApproval(account);
      if (!(await s.comps.list(account.id)).some((c) => c.id === path[1])) {
        throw new HttpError(404, "no-comp", "That is not one of your competitions.");
      }
      const session = await s.comps.open(path[1]!, account.id);
      if (!session) {
        throw new HttpError(409, "no-owner", "Your account cannot open this one. Sign in with the competition's code, and your username and password there.");
      }
      // The password may have changed while the competition was answering. Then this must not remain.
      if (me()?.id !== account.id) {
        store.oweSignOut(account.id);
        await leaveComps();
        throw signedOut();
      }
      return answer(session satisfies Session);
    }

    case "POST device":
      return answer(await device());
    case "GET device": {
      const { label, created } = pairing(url.searchParams.get("code"));
      return answer({ label, createdAt: created });
    }
    case "GET devices":
      return answer(store.devices(need().id));
    case "POST devices":
      if (path[2] !== "remove") break;
      if (!store.removeDevice(need().id, path[1]!)) throw new HttpError(404, "no-device", "That PC is no longer linked.");
      return answer({ ok: true });
  }
  throw new HttpError(404, "not-found", "Nothing here.");

  /** Only for people who are signed in, and each wrong code counts as a guess. */
  function pairing(given: unknown): { label: string; created: number; code: string; account: AccountRow } {
    const account = need();
    const tries: Bucket = [`code:${account.id}`, 10];
    store.attempt(...guess, tries);
    const letters = String(given ?? "").toUpperCase().replace(/[^A-Z]/g, "");
    const found = letters.length === 8 ? store.pairing(`${letters.slice(0, 4)}-${letters.slice(4)}`) : null;
    if (!found) throw new HttpError(404, "no-code", "That code is not waiting any more. Start again on the PC.");
    store.refund(...guess);
    store.refund(tries);
    return { ...found, account };
  }

  async function device(): Promise<unknown> {
    if (path[1] === "start") {
      store.attempt(...make);
      store.oneOf("pc", s.limits?.pcs ?? 300, "Very many PCs are asking right now. Try again in a few minutes.");
      const label = computerName(body.label);
      const [deviceCode, hash] = await freshToken();
      let userCode: string;
      do userCode = shortCode();
      while (!store.addPairing(hash, userCode, label));
      return {
        deviceCode,
        userCode,
        url: `${url.origin}/link`,
        expiresAt: store.now() + PAIRING_LIFE,
        interval: POLL_SECONDS,
      } satisfies DeviceStart;
    }
    if (path[1] === "poll") {
      const [token, hash] = await freshToken();
      const found = store.collectPairing(await sha256(String(body.deviceCode ?? "")), hash);
      if (typeof found === "string") return { status: found } satisfies DevicePoll;
      return { status: "ready", token, account: { name: found.name, email: found.email, status: found.status } } satisfies DevicePoll;
    }
    if (path[1] === "confirm") {
      if (typeof body.allow !== "boolean") throw new HttpError(400, "bad-answer", "Allow it or not?");
      const found = pairing(body.userCode);
      store.answerPairing(found.code, found.account.id, body.allow);
      return { ok: true };
    }
    throw new HttpError(404, "not-found", "Nothing here.");
  }

  async function googleStart(): Promise<Response> {
    if (!s.google || !isPrivate(url)) return goTo("/account?error=google");
    const flow = newFlow(safePath(url.searchParams.get("next")) ?? "/account");
    cookies.push(setCookie(url, "tb-google", packFlow(flow), 10 * MINUTE));
    return goTo(await googleUrl(s.google, flow, `${url.origin}/api/account/google/callback`));
  }

  async function googleCallback(): Promise<Response> {
    const flow = unpackFlow(cookie(request, url, "tb-google"), url.searchParams.get("state"));
    cookies.push(setCookie(url, "tb-google", "", 0));
    try {
      const code = url.searchParams.get("code");
      if (!s.google || !flow || !code) throw new Error(`no ${!s.google ? "setup" : !flow ? "matching state" : `code: ${url.searchParams.get("error")}`}`);
      store.attempt(...guess);
      const person = await googlePerson(s.google, flow, code, `${url.origin}/api/account/google/callback`, store.now());
      const email = normalEmail(person.email);
      if (!email) throw new Error("the address cannot be used");
      const [token, hash] = await freshToken();
      const account = fromGoogle(person.sub, email, person.name);
      store.refund(...guess);
      if (store.owed().some((o) => o.account === account.id)) await leaveComps();
      if (account.status === "blocked") return goTo("/account?error=blocked");
      signIn(token, hash, account.id);
      return goTo(safePath(flow.next) ?? "/account");
    } catch (e) {
      console.warn("Google sign-in failed:", e instanceof Error ? e.message : e);
      return goTo("/account?error=google");
    }
  }

  function fromGoogle(sub: string, email: string, given: string): AccountRow {
    const known = store.byGoogle(sub);
    if (known) return known;
    const same = store.byEmail(email);
    if (!same) {
      const name = given.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim().slice(0, 80) || email.split("@")[0]!;
      return store.add({ email, name, about: "", verified: 1, google: sub, pass: null })!;
    }
    if (!same.verified) {
      store.note(null, `gave the unproven account ${called(same)} to the Google user with that address`);
      return store.takeOver(same.id, sub);
    }
    // An address can pass to somebody new, at a company for example. That is not the same person.
    if (same.google) throw new Error("the address belongs to another Google user here");
    return store.change(same.id, { google: sub });
  }

  async function admin(): Promise<unknown> {
    needAdmin();
    const [what, id, verb] = path;
    const target = (): AccountRow => {
      const account = store.get(id ?? "");
      if (!account) throw noAccount();
      return account;
    };
    const view = (a: AccountRow, comps: Record<Id, number>): AdminAccount => ({ ...store.show(a), lastSeen: a.seen, comps: comps[a.id] ?? 0 });

    if (what === "log" && !post) return store.log();
    if (what === "accounts" && !post && !id) {
      const counts = await s.comps.counts();
      return store.all().map((a) => view(a, counts));
    }
    if (what === "comps" && !post && !id) {
      return (await s.comps.list()).map(({ account, ...c }): AdminComp => {
        const owner = account ? store.get(account) : null;
        return { ...c, owner: owner && { id: owner.id, name: owner.name, email: owner.email } };
      });
    }
    if (!post || !id) throw new HttpError(404, "not-found", "Nothing here.");

    if (what === "accounts" && !verb) {
      const by = needAdmin();
      const before = target();
      const changed = update(by, before);
      if (changed.status === "blocked" || (before.admin && !changed.admin)) await leaveComps();
      return view(changed, await s.comps.counts());
    }
    if (what === "accounts" && verb === "reset-link") {
      const [token, hash] = await freshToken();
      const by = needAdmin();
      const account = target();
      checkRank(by, account);
      if (account.status === "blocked") throw new HttpError(409, "blocked", "This account is blocked. Unblock it first.");
      const expiresAt = store.addLink(hash, "reset", account.id, by.id);
      store.note(by, `made a password link for ${called(account)}`);
      return { url: secretLink("reset", token), expiresAt };
    }
    if (what === "accounts" && verb === "delete") {
      const by = needAdmin();
      const account = target();
      if (account.id === by.id) throw new HttpError(409, "yourself", "You cannot delete your own account. Ask another administrator.");
      checkRank(by, account);
      store.remove(account.id);
      store.note(by, `deleted the account of ${called(account)}`);
      await leaveComps();
      return { ok: true };
    }
    if (what === "comps" && (verb === "open" || verb === "delete")) {
      const comp = (await s.comps.list()).find((c) => c.id === id);
      if (!comp) throw new HttpError(404, "no-comp", "That competition is not here.");
      if (verb === "open") return enter(comp);
      if (String(body.code ?? "").trim().toUpperCase() !== comp.code) {
        throw new HttpError(400, "wrong-code", "That is not the code of this competition.");
      }
      const by = needAdmin();
      // Noted first, so that it is on record even if something breaks off half-way.
      store.note(by, `deleted the competition ${comp.name} (${comp.code})`);
      await s.comps.remove(comp.id);
      return { ok: true };
    }
    throw new HttpError(404, "not-found", "Nothing here.");
  }

  async function enter(comp: OnlineComp & { account: Id | null }): Promise<Session> {
    const by = needAdmin();
    store.note(by, `opened the competition ${comp.name} (${comp.code})`);
    // In their own competitions they are the owner they always were.
    const own = comp.account === by.id ? await s.comps.open(comp.id, by.id) : null;
    const session = own ?? (await s.comps.enter(comp.id, by));
    if (!session) throw new HttpError(404, "no-comp", "That competition is not here.");
    // They may have lost the right while the competition was answering. Then this must not remain.
    if (!me()?.admin) {
      store.oweSignOut(by.id);
      await leaveComps();
      needAdmin();
      throw signedOut();
    }
    return session;
  }

  /** Whoever may not appoint administrators cannot put them out either, nor get into their accounts. */
  function checkRank(by: AccountRow, account: AccountRow): void {
    if (account.id === by.id) return;
    if (store.permanent(account)) throw new HttpError(403, "permanent", "This administrator is set by the server itself, and cannot be changed here.");
    if (account.admin && !store.appoints(by)) throw new HttpError(403, "not-appointer", "Only the main administrator can change other administrators.");
  }

  function update(by: AccountRow, account: AccountRow): AccountRow {
    const { status = account.status, admin } = body as { status?: AccountStatus; admin?: boolean };
    if (!["pending", "approved", "blocked"].includes(status) || (admin !== undefined && typeof admin !== "boolean")) {
      throw new HttpError(400, "bad-change", "That change could not be read.");
    }
    checkRank(by, account);
    if (admin && !account.admin && !store.appoints(by)) throw new HttpError(403, "not-appointer", "Only the main administrator can make somebody an administrator.");
    if (admin && status !== "approved") throw new HttpError(409, "not-approved", "Approve the account first. Only approved accounts can be administrators.");
    // Losing approval takes the administrator's rights along.
    const rights = status === "approved" && (admin ?? !!account.admin);
    if (account.id === by.id && !rights) {
      throw new HttpError(409, "yourself", "You cannot block or demote yourself. Ask another administrator.");
    }
    if (status === "blocked") store.signOutEverywhere(account.id);
    if (!rights) store.dropLinksBy(account.id);
    if (status !== account.status) {
      const verb = { pending: "took back the approval of", approved: account.status === "blocked" ? "unblocked" : "approved", blocked: "blocked" }[status];
      store.note(by, `${verb} ${called(account)}`);
    }
    if (rights !== !!account.admin) store.note(by, rights ? `made ${called(account)} an administrator` : `took administrator rights from ${called(account)}`);
    return store.change(account.id, { status, admin: rights ? 1 : 0, approved: account.approved ?? (status === "approved" ? store.now() : null) });
  }
}

function shortCode(): string {
  let out = "";
  while (out.length < 8) {
    // 240 is the largest multiple of 20 in a byte, so every letter is equally likely.
    for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 240 && out.length < 8) out += LETTERS[b % 20];
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

function letter(kind: "reset" | "verify", link: string): Omit<Mail, "to"> {
  const { subject, ask, note } = {
    reset: {
      subject: "Choose a new TrophyBase password",
      ask: "Open this link to choose a new password. It works once, for 24 hours.",
      note: "If you did not ask for this, ignore this email. Your password stays as it is.",
    },
    verify: {
      subject: "Confirm your address for TrophyBase",
      ask: "Open this link in the browser where you signed up, to confirm that this address is yours. It works for 48 hours.",
      note: "If you did not sign up at TrophyBase, ignore this email.",
    },
  }[kind];
  return { subject, text: `${ask}\n\n${link}\n\n${note}\n`, html: `<p>${ask}</p><p><a href="${link}">${link}</a></p><p>${note}</p>` };
}
