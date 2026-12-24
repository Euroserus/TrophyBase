import { DurableObject } from "cloudflare:workers";
import { CONFIG_ENTITIES, randomId } from "@trophybase/core";
import type { Template, TemplateCard } from "@trophybase/core";
import type { Env } from "./index.ts";

const MAX_TEMPLATE = 1024 * 1024;

/** Which code belongs to which competition, and the public template gallery. */
export class Registry extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, comp TEXT NOT NULL) WITHOUT ROWID`);
    ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS templates (
         id TEXT PRIMARY KEY, comp TEXT NOT NULL, published INTEGER NOT NULL, card TEXT NOT NULL, body TEXT NOT NULL) WITHOUT ROWID`,
    );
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
