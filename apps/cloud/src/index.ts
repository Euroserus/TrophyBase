import { randomId } from "@trophybase/core";
import type { CreateRequest, Health, LoginRequest, Session, Template, TemplateCard } from "@trophybase/core";
import { checkCode, checkCreate, errorResponse, HttpError, json, readBody, sameText } from "@trophybase/core/server";
import { Competition } from "./competition.ts";
import { Registry } from "./registry.ts";
import { version } from "../../../package.json";

export { Competition, Registry };

export interface Env {
  ASSETS: Fetcher;
  COMP: DurableObjectNamespace<Competition>;
  REGISTRY: DurableObjectNamespace<Registry>;
  /** When set, creating or uploading a competition needs this key. Set it with `wrangler secret put CREATE_KEY`. */
  CREATE_KEY?: string;
}

const COMP_ID = /^[a-z0-9]{8,32}$/;

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.href, 301);
    }
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await route(request, env, url);
    } catch (e) {
      return errorResponse(e);
    }
  },
} satisfies ExportedHandler<Env>;

const registry = (env: Env) => env.REGISTRY.get(env.REGISTRY.idFromName("main"));
const competition = (env: Env, id: string) => env.COMP.get(env.COMP.idFromName(id));

/** Pass a request on to the object that holds the competition. */
const forward = (env: Env, id: string, action: string, init: RequestInit) =>
  competition(env, id).fetch(`https://comp/${action}`, init);

function checkKey(env: Env, given: unknown): void {
  if (env.CREATE_KEY && !sameText(String(given ?? ""), env.CREATE_KEY)) {
    throw new HttpError(403, "create-key", "That is not the right organiser key for this server.");
  }
}

async function find(env: Env, code: unknown): Promise<string> {
  const id = await registry(env).find(String(code ?? "").toUpperCase());
  if (!id) throw new HttpError(404, "no-comp", "No competition here uses that code.");
  return id;
}

async function route(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.slice(5).split("/").map(decodeURIComponent);
  const post = request.method === "POST";

  if (path[0] === "health") {
    return json({ ok: true, kind: "cloud", version, time: Date.now(), createKeyNeeded: !!env.CREATE_KEY } satisfies Health);
  }

  if (path[0] === "comps" && post) {
    const r = await readBody<CreateRequest>(request);
    checkCreate(r);
    checkKey(env, r.createKey);
    const id = randomId(16);
    if (!(await registry(env).claim(r.code, id))) {
      throw new HttpError(409, "code-taken", `The code ${r.code} is already in use. Choose another.`);
    }
    try {
      return json((await competition(env, id).create(id, r)) as Session, 201);
    } catch (e) {
      await registry(env).release(r.code, id);
      throw e;
    }
  }

  // A competition that was started on a PC, moving its first copy to the cloud.
  if (path[0] === "adopt" && post) {
    const r = await readBody<{ compId: string; code: string; createKey?: string; label?: string }>(request);
    checkCode(r.code);
    checkKey(env, r.createKey);
    if (!COMP_ID.test(String(r.compId))) throw new HttpError(400, "bad-id", "The competition could not be read.");
    if (!(await registry(env).claim(r.code, r.compId))) {
      throw new HttpError(409, "code-taken", `The code ${r.code} is already in use here by another competition.`);
    }
    const link = await competition(env, r.compId).adopt(r.compId, r.code, String(r.label ?? "Scoring PC"));
    if (!link) throw new HttpError(409, "already-here", "This competition is already here. Link to it as an owner instead.");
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
