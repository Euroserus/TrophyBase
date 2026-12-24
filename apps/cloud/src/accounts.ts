import { DurableObject } from "cloudflare:workers";
import type { Id, Session } from "@trophybase/core";
import { AccountStore, errorResponse, handleAccount, HttpError, mayCreate, normalEmail } from "@trophybase/core/server";
import type { AccountServices } from "@trophybase/core/server";
import { durableSql } from "./competition.ts";
import { competition, registry } from "./index.ts";
import type { Env } from "./index.ts";

/** Asking every competition for its name wakes each of them, so not all at the same time. */
const AT_ONCE = 40;
const SWEEP = 24 * 60 * 60_000;
const RETRY = 10 * 60_000;

/** Organisers' accounts: who may put a competition on this server, and who decides that. */
export class Accounts extends DurableObject<Env> {
  private readonly store: AccountStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const named = (env.ADMIN_EMAILS ?? "").split(/[\s,;]+/).flatMap((e) => normalEmail(e) ?? []);
    this.store = new AccountStore(durableSql(ctx.storage), Date.now, named);
    void ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + SWEEP);
    });
  }

  /** Once a day, and sooner when a competition could not be told to end somebody's session. */
  override async alarm(): Promise<void> {
    this.store.sweep(new Set(Object.keys(await registry(this.env).counts())));
    await this.ctx.storage.setAlarm(Date.now() + SWEEP);
    await this.settle();
  }

  private async settle(): Promise<void> {
    for (const owed of this.store.owed()) {
      try {
        const own = (await registry(this.env).comps(owed.account)).map((c) => c.id);
        const visited = (await registry(this.env).visits()).filter((v) => v.account === owed.account).map((v) => v.comp);
        const comps = [...new Set([...own, ...visited])];
        let failed: PromiseRejectedResult | undefined;
        for (let i = 0; i < comps.length; i += AT_ONCE) {
          const some = comps.slice(i, i + AT_ONCE).map((id) => competition(this.env, id).endSessionsOfAccount(owed.account, owed.before));
          failed ??= (await Promise.allSettled(some)).find((r) => r.status === "rejected");
        }
        if (failed) throw failed.reason;
        // Only now, because this is how they are found.
        if (!this.store.get(owed.account)) await registry(this.env).disown(owed.account);
        this.store.settled(owed);
      } catch (e) {
        console.error("Could not end every session of an account, trying again later:", e);
        await this.ctx.storage.setAlarm(Date.now() + RETRY);
      }
    }
    try {
      const former = (id: Id) => !this.store.get(id)?.admin;
      for (const { account, comp } of await registry(this.env).visits()) {
        if (!former(account)) continue;
        // Kept while the competition is gone: a PC may bring it back, with them in it.
        if ((await competition(this.env, comp).dismissSiteAdmin(account)) && former(account)) await registry(this.env).endVisit(account, comp);
      }
    } catch (e) {
      console.error("Could not put a former administrator out of every competition, trying again later:", e);
      await this.ctx.storage.setAlarm(Date.now() + RETRY);
    }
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
      limits: { signups: Number(env.SIGNUPS_PER_HOUR) || undefined, pcs: Number(env.PCS_PER_HOUR) || undefined },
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
        open: async (id, account) => {
          const owner = await registry(env).ownerOf(id);
          return owner ? ((await competition(env, id).openAsOwner(owner, account)) as Session | null) : null;
        },
        enter: async (id, { id: account, name }) => {
          await registry(env).visit(account, id); // first, so that they can always be found again
          return (await competition(env, id).openAsSiteAdmin({ id: account, name })) as Session | null;
        },
        remove: async (id) => {
          // In this order: if it breaks off, the code is still listed and it can be done again.
          await competition(env, id).wipe();
          await registry(env).forget(id);
        },
        settle: () => this.settle(),
      },
    };
  }
}
