import { randomId } from "@trophybase/core";
import type { CreateRequest, Health, LoginRequest, Session, Template, TemplateCard } from "@trophybase/core";
import { checkCode, checkCreate, errorResponse, HttpError, json, readBody } from "@trophybase/core/server";
import { Accounts } from "./accounts.ts";
import { Competition } from "./competition.ts";
import { Registry } from "./registry.ts";
import { version } from "../../../package.json";

export { Accounts, Competition, Registry };

export interface Env {
  ASSETS: Fetcher;
  COMP: DurableObjectNamespace<Competition>;
  REGISTRY: DurableObjectNamespace<Registry>;
  ACCOUNTS: DurableObjectNamespace<Accounts>;
  /** Makes whoever enters it an administrator. Without it nobody can be the first one. */
  SETUP_KEY?: string;
  /** Both or neither: without them only email and password are offered. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Both or neither: without them no emails are sent. */
  EMAIL?: SendEmail;
  EMAIL_FROM?: string;
  /** For tests, which bring their own Google and GitHub. */
  GOOGLE_AUTH_URL?: string;
  GOOGLE_TOKEN_URL?: string;
  GITHUB_LATEST_URL?: string;
}

const COMP_ID = /^[a-z0-9]{8,32}$/;

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.href, 301);
    }
    if (!url.pathname.startsWith("/api/")) return page(request, env, url);
    try {
      return await route(request, env, url);
    } catch (e) {
      return errorResponse(e);
    }
  },
} satisfies ExportedHandler<Env>;

export const registry = (env: Env) => env.REGISTRY.get(env.REGISTRY.idFromName("main"));
const accounts = (env: Env) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName("main"));
export const competition = (env: Env, id: string) => env.COMP.get(env.COMP.idFromName(id));

/** Pass a request on to the object that holds the competition. */
const forward = (env: Env, id: string, action: string, init: RequestInit) =>
  competition(env, id).fetch(`https://comp/${action}`, init);

/** Where somebody is signed in or arrives with a secret link: never inside another site, and no word to it. */
const PRIVATE_PAGES = /^\/(account|admin|link|reset|verify)(\/|$)/;

async function page(request: Request, env: Env, url: URL): Promise<Response> {
  const response = await env.ASSETS.fetch(request);
  if (!PRIVATE_PAGES.test(url.pathname)) return response;
  const guarded = new Response(response.body, response);
  guarded.headers.set("x-frame-options", "DENY");
  guarded.headers.set("content-security-policy", "frame-ancestors 'none'");
  guarded.headers.set("referrer-policy", "same-origin");
  return guarded;
}

/** The approved account behind this request. */
async function creator(env: Env, request: Request): Promise<string> {
  const headers = ["authorization", "cookie", "origin"].flatMap((name): [string, string][] => {
    const value = request.headers.get(name);
    return value === null ? [] : [[name, value]];
  });
  const answer = await accounts(env).mayCreate(request.url, headers);
  if ("account" in answer) return answer.account;
  throw new HttpError(answer.status, answer.code, answer.message);
}

async function find(env: Env, code: unknown): Promise<string> {
  const id = await registry(env).find(String(code ?? "").toUpperCase());
  if (!id) throw new HttpError(404, "no-comp", "No competition here uses that code.");
  return id;
}

async function route(request: Request, env: Env, url: URL): Promise<Response> {
  let path: string[];
  try {
    path = url.pathname.slice(5).split("/").map(decodeURIComponent);
  } catch {
    throw new HttpError(404, "not-found", "Nothing here.");
  }
  const post = request.method === "POST";

  if (path[0] === "health") {
    return json({ ok: true, kind: "cloud", version, time: Date.now(), accountNeeded: true } satisfies Health);
  }

  if (path[0] === "account" || path[0] === "admin") return accounts(env).fetch(request);

  if (path[0] === "download" && (path[1] === "windows" || path[1] === "mac")) {
    const to = await registry(env).installer(path[1]);
    return new Response(null, { status: 302, headers: { location: to, "cache-control": "no-store" } });
  }

  if (path[0] === "comps" && post) {
    const account = await creator(env, request);
    const r = await readBody<CreateRequest>(request);
    checkCreate(r);
    const id = randomId(16);
    if (!(await registry(env).claim(r.code, id))) {
      throw new HttpError(409, "code-taken", `The code ${r.code} is already in use. Choose another.`);
    }
    try {
      const session = (await competition(env, id).create(id, r)) as Session;
      await registry(env).record(id, account, session.name);
      return json(session, 201);
    } catch (e) {
      await registry(env).release(r.code, id);
      throw e;
    }
  }

  // A competition that was started on a PC, moving its first copy to the cloud.
  if (path[0] === "adopt" && post) {
    const account = await creator(env, request);
    const r = await readBody<{ compId: string; code: string; name?: string; label?: string }>(request);
    checkCode(r.code);
    if (!COMP_ID.test(String(r.compId))) throw new HttpError(400, "bad-id", "The competition could not be read.");
    if (!(await registry(env).claim(r.code, r.compId))) {
      throw new HttpError(409, "code-taken", `The code ${r.code} is already in use here by another competition.`);
    }
    const link = await competition(env, r.compId).adopt(r.compId, r.code, String(r.label ?? "Scoring PC"));
    if (!link) {
      // It may be here under another code, and then must not hold this one as well.
      if ((await competition(env, r.compId).summary())?.code !== r.code) await registry(env).release(r.code, r.compId);
      throw new HttpError(409, "already-here", "This competition is already here. Link to it as an owner instead.");
    }
    await registry(env).record(r.compId, account, String(r.name ?? "").slice(0, 200));
    return json(link, 201);
  }

  if (path[0] === "login" && post) {
    const r = await readBody<LoginRequest>(request);
    return forward(env, await find(env, r.code), "login", { method: "POST", body: JSON.stringify(r) });
  }

  if (path[0] === "public" && path[1]) return forward(env, await find(env, path[1]), "public", {});

  if (path[0] === "templates") {
    if (!path[1]) return json((await registry(env).listTemplates()) satisfies TemplateCard[]);
    const t = await registry(env).template(path[1]);
    if (!t) throw new HttpError(404, "no-template", "That template is no longer published.");
    return json(t);
  }

  if (path[0] === "c" && path[1] && COMP_ID.test(path[1]) && path[2]) {
    const id = path[1];
    if (path[2] === "templates") {
      const role = await competition(env, id).roleOf(request.headers.get("authorization") ?? "");
      if (role !== "owner" && role !== "admin") throw new HttpError(403, "not-allowed", "Your role does not allow this.");
      if (request.method === "DELETE") {
        await registry(env).withdraw(String(path[3]), id);
        return json({ ok: true });
      }
      if (post) {
        const published = await registry(env).publish(id, await readBody<Template>(request));
        if (!published) throw new HttpError(413, "too-big", "This template is too large to publish.");
        return json({ id: published }, 201);
      }
      return json((await registry(env).publishedBy(id)) satisfies TemplateCard[]);
    }
    return competition(env, id).fetch(new Request(`https://comp/${path[2]}${url.search}`, request));
  }

  throw new HttpError(404, "not-found", "Nothing here.");
}
