import { DurableObject } from "cloudflare:workers";
import { CONFIG_ENTITIES, randomId } from "@trophybase/core";
import type { Id, OnlineComp, Template, TemplateCard } from "@trophybase/core";
import type { Env } from "./index.ts";

const MAX_TEMPLATE = 1024 * 1024;
const RELEASES = "https://github.com/Euroserus/TrophyBase/releases";
/** What installed apps read to update themselves. Unlike GitHub's API it has no hourly limit. */
const LATEST = `${RELEASES}/latest/download/latest.json`;
export type Computer = "windows" | "mac";
type Installers = { until: number } & Partial<Record<Computer, string>>;

/** Which code belongs to which competition, who put it here, and the public template gallery. */
export class Registry extends DurableObject<Env> {
  private asking: Promise<void> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, comp TEXT NOT NULL) WITHOUT ROWID`);
    ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS templates (
         id TEXT PRIMARY KEY, comp TEXT NOT NULL, published INTEGER NOT NULL, card TEXT NOT NULL, body TEXT NOT NULL) WITHOUT ROWID`,
    );
    // Competitions from before there were accounts have a code but no row here.
    ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS comps (id TEXT PRIMARY KEY, account TEXT, owner TEXT, name TEXT NOT NULL, created INTEGER NOT NULL) WITHOUT ROWID`,
    );
    // Where administrators of the website went in, to put them out once they are none any more.
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS visits (account TEXT NOT NULL, comp TEXT NOT NULL, PRIMARY KEY (account, comp)) WITHOUT ROWID`);
  }

  find(code: string): string | null {
    return (this.ctx.storage.sql.exec(`SELECT comp FROM codes WHERE code = ?`, code).toArray()[0]?.comp as string) ?? null;
  }

  /** False when somebody else already has this code. */
  claim(code: string, comp: string): boolean {
    this.ctx.storage.sql.exec(`INSERT INTO codes (code, comp) VALUES (?, ?) ON CONFLICT (code) DO NOTHING`, code, comp);
    return this.find(code) === comp;
  }

  release(code: string, comp: string): void {
    this.ctx.storage.sql.exec(`DELETE FROM codes WHERE code = ? AND comp = ?`, code, comp);
  }

  /** `owner` is the member in it that the account may come in as. */
  record(comp: Id, account: Id, owner: Id | null, name: string): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO comps (id, account, owner, name, created) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET account = excluded.account, owner = excluded.owner, name = excluded.name, created = excluded.created`,
      comp,
      account,
      owner,
      name,
      Date.now(),
    );
  }

  /** All of them, or one account's. The name is the one it started with. */
  comps(account?: Id): (OnlineComp & { account: Id | null })[] {
    return this.ctx.storage.sql
      .exec(
        `SELECT c.comp AS id, c.code, k.account, COALESCE(k.name, '') AS name, COALESCE(k.created, 0) AS createdAt
         FROM codes c LEFT JOIN comps k ON k.id = c.comp WHERE ?1 IS NULL OR k.account = ?1`,
        account ?? null,
      )
      .toArray() as unknown as (OnlineComp & { account: Id | null })[];
  }

  ownerOf(comp: Id): Id | null {
    return (this.ctx.storage.sql.exec(`SELECT owner FROM comps WHERE id = ?`, comp).toArray()[0]?.owner as Id | null) ?? null;
  }

  counts(): Record<Id, number> {
    const rows = this.ctx.storage.sql.exec(`SELECT account, COUNT(*) AS n FROM comps WHERE account IS NOT NULL GROUP BY account`).toArray();
    return Object.fromEntries(rows.map((r) => [r.account as string, r.n as number]));
  }

  visit(account: Id, comp: Id): void {
    this.ctx.storage.sql.exec(`INSERT INTO visits (account, comp) VALUES (?, ?) ON CONFLICT DO NOTHING`, account, comp);
  }

  visits(): { account: Id; comp: Id }[] {
    return this.ctx.storage.sql.exec(`SELECT account, comp FROM visits`).toArray() as unknown as { account: Id; comp: Id }[];
  }

  endVisit(account: Id, comp: Id): void {
    this.ctx.storage.sql.exec(`DELETE FROM visits WHERE account = ? AND comp = ?`, account, comp);
  }

  disown(account: Id): void {
    this.ctx.storage.sql.exec(`UPDATE comps SET account = NULL WHERE account = ?`, account);
  }

  /** The competition was deleted: its code is free again and its templates are gone. */
  forget(comp: Id): void {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(`DELETE FROM codes WHERE comp = ?`, comp);
      this.ctx.storage.sql.exec(`DELETE FROM templates WHERE comp = ?`, comp);
      this.ctx.storage.sql.exec(`DELETE FROM comps WHERE id = ?`, comp);
    });
  }

  /** Where to download the app. Keeps the last good answer for when GitHub cannot be reached. */
  async installer(computer: Computer): Promise<string> {
    const kept = this.ctx.storage.kv.get<Installers>("installers");
    if (!kept || Date.now() > kept.until) await (this.asking ??= this.askGitHub(kept).finally(() => (this.asking = null)));
    return this.ctx.storage.kv.get<Installers>("installers")?.[computer] ?? `${RELEASES}/latest`;
  }

  private async askGitHub(kept?: Installers): Promise<void> {
    try {
      const r = await fetch(this.env.GITHUB_LATEST_URL || LATEST, {
        headers: { "user-agent": "TrophyBase" },
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
      const { version, platforms } = (await r.json()) as { version: string; platforms: Record<string, unknown> };
      // Only the number is taken from the file, so it can never send anybody to another site.
      if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("no version");
      const file = (platform: string, name: string) => (platforms?.[platform] ? `${RELEASES}/download/v${version}/TrophyBase_${version}_${name}` : undefined);
      this.ctx.storage.kv.put("installers", {
        until: Date.now() + 10 * 60_000,
        windows: file("windows-x86_64", "x64-setup.exe"),
        mac: file("darwin-aarch64", "universal.dmg"),
      } satisfies Installers);
    } catch (e) {
      console.warn("Could not ask for the newest release:", e);
      this.ctx.storage.kv.put("installers", { ...kept, until: Date.now() + 60_000 } satisfies Installers);
    }
  }

  listTemplates(): TemplateCard[] {
    return this.ctx.storage.sql
      .exec(`SELECT card FROM templates ORDER BY published DESC LIMIT 200`)
      .toArray()
      .map((r) => JSON.parse(r.card as string) as TemplateCard);
  }

  publishedBy(comp: string): TemplateCard[] {
    return this.ctx.storage.sql
      .exec(`SELECT card FROM templates WHERE comp = ? ORDER BY published DESC`, comp)
      .toArray()
      .map((r) => JSON.parse(r.card as string) as TemplateCard);
  }

  template(id: string): Template | null {
    const row = this.ctx.storage.sql.exec(`SELECT body FROM templates WHERE id = ?`, id).toArray()[0];
    return row ? (JSON.parse(row.body as string) as Template) : null;
  }

  /** Null when the template is too large to keep. */
  publish(comp: string, t: Template): string | null {
    const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
    // Teams, people and marks can never be published by accident: only these kinds of document are kept.
    const docs = (Array.isArray(t?.docs) ? t.docs : [])
      .filter((d) => CONFIG_ENTITIES.includes(d.entity) && d.entity !== "team")
      .map((d) => ({ entity: d.entity, key: String(d.key), data: d.data }));
    const id = randomId(10);
    const clean: Template = {
      format: "trophybase.template/1",
      id,
      name: text(t?.name, 80) || "Untitled",
      summary: text(t?.summary, 400),
      author: text(t?.author, 80),
      tags: (Array.isArray(t?.tags) ? t.tags : []).slice(0, 6).map((x) => text(x, 30)),
      docs,
    };
    const body = JSON.stringify(clean);
    if (body.length > MAX_TEMPLATE) return null;
    const { docs: _, ...card } = clean;
    const publishedAt = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO templates (id, comp, published, card, body) VALUES (?, ?, ?, ?, ?)`,
      id,
      comp,
      publishedAt,
      JSON.stringify({ ...card, publishedAt } satisfies TemplateCard),
      body,
    );
    return id;
  }

  withdraw(id: string, comp: string): void {
    this.ctx.storage.sql.exec(`DELETE FROM templates WHERE id = ? AND comp = ?`, id, comp);
  }
}
