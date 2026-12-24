import { DurableObject } from "cloudflare:workers";
import type { Id, Session } from "@trophybase/core";
import { AccountStore, errorResponse, handleAccount, HttpError, mayCreate } from "@trophybase/core/server";
import type { AccountServices } from "@trophybase/core/server";
import { durableSql } from "./competition.ts";
import { competition, registry } from "./index.ts";
import type { Env } from "./index.ts";

/** Asking every competition for its name wakes each of them, so not all at the same time. */
const AT_ONCE = 40;

/** Organisers' accounts: who may put a competition on this server, and who decides that. */
export class Accounts extends DurableObject<Env> {
  private readonly store: AccountStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new AccountStore(durableSql(ctx.storage));
  }

  override async fetch(request: Request): Promise<Response> {
    try {
      return await handleAccount(this.store, request, this.services(request));
    } catch (e) {
      return errorResponse(e);
    }
  }

  /** The account that is asking to put a competition here, or why it may not. */
  async mayCreate(url: string, headers: [string, string][]): Promise<{ account: Id } | { status: number; code: string; message: string }> {
    try {
      return { account: await mayCreate(this.store, new Request(url, { headers })) };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, code: e.code, message: e.message };
      throw e;
    }
  }

  private services(request: Request): AccountServices {
    const { env } = this;
    const { EMAIL, EMAIL_FROM } = env;
    return {
      ip: request.headers.get("cf-connecting-ip") ?? "unknown",
      setupKey: env.SETUP_KEY,
      google:
        env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
          ? {
              id: env.GOOGLE_CLIENT_ID,
              secret: env.GOOGLE_CLIENT_SECRET,
              authUrl: env.GOOGLE_AUTH_URL || "https://accounts.google.com/o/oauth2/v2/auth",
              tokenUrl: env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token",
            }
          : undefined,
      mail: EMAIL && EMAIL_FROM ? async (mail) => void (await EMAIL.send({ from: EMAIL_FROM, ...mail })) : undefined,
      later: (work) => this.ctx.waitUntil(work),
      comps: {
        list: async (account) => {
          const known = await registry(env).comps(account);
          const out: typeof known = [];
          for (let i = 0; i < known.length; i += AT_ONCE) {
            const some = known.slice(i, i + AT_ONCE).map(async (c) => {
              const now = await competition(env, c.id).summary().catch(() => null);
              return { ...c, name: now?.name || c.name || c.code, createdAt: c.createdAt || now?.createdAt || 0 };
            });
            out.push(...(await Promise.all(some)));
          }
          return out.sort((a, b) => b.createdAt - a.createdAt);
        },
        counts: async () => registry(env).counts(),
        open: async (id) => (await competition(env, id).openAsOwner()) as Session | null,
        remove: async (id) => {
          // In this order: if it breaks off, the code is still listed and it can be done again.
          await competition(env, id).wipe();
          await registry(env).forget(id);
        },
        disown: async (account) => registry(env).disown(account),
      },
    };
  }
}
