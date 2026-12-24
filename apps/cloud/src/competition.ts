import { DurableObject } from "cloudflare:workers";
import type { CreateRequest, Role, Session } from "@trophybase/core";
import { bearer, CompStore, createComp, errorResponse, handleComp, HttpError, linkHub, sha256 } from "@trophybase/core/server";
import type { Sql } from "@trophybase/core/server";
import type { Env } from "./index.ts";

export function durableSql(storage: DurableObjectStorage): Sql {
  return {
    all: (query, ...params) => storage.sql.exec(query, ...params).toArray() as ReturnType<Sql["all"]>,
    transaction: (fn) => storage.transactionSync(fn),
  };
}

/** One competition. Cloudflare keeps 30 days of restore points for its storage. */
export class Competition extends DurableObject<Env> {
  private readonly store: CompStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new CompStore(durableSql(ctx.storage));
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  create(id: string, r: CreateRequest): Promise<Session> {
    return createComp(this.store, id, r);
  }

  async adopt(id: string, code: string, label: string): Promise<{ token: string } | null> {
    if (this.store.exists()) return null;
    this.store.init(id, code);
    return linkHub(this.store, "", label);
  }

  async roleOf(authorization: string): Promise<Role | null> {
    if (!this.store.exists()) return null;
    const token = authorization.replace(/^Bearer /, "");
    const session = this.store.session(await sha256(token));
    return session?.kind === "user" ? (this.store.access(session.member)?.me.role ?? null) : null;
  }

  override async fetch(request: Request): Promise<Response> {
    const action = new URL(request.url).pathname.slice(1);
    try {
      if (action === "ws") return await this.subscribe(request);
      return await handleComp(this.store, request, action, () => this.poke());
    } catch (e) {
      return errorResponse(e);
    }
  }

  private async subscribe(request: Request): Promise<Response> {
    if (request.headers.get("upgrade") !== "websocket") throw new HttpError(426, "upgrade", "Expected a WebSocket.");
    const session = this.store.exists() ? this.store.session(await sha256(bearer(request))) : null;
    if (!session || (session.kind === "user" && !this.store.access(session.member))) {
      throw new HttpError(401, "signed-out", "Sign in again to continue.");
    }
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": "trophybase" } });
  }

  /** Tell everyone connected that there is something new to fetch. */
  private poke(): void {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send("poke");
      } catch {
        // Already gone; its owner will reconnect.
      }
    }
  }

  override webSocketMessage(): void {}
  override webSocketClose(): void {}
}
