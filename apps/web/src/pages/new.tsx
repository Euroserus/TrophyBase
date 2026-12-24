import { CODE_PATTERN, MIN_PASSWORD, randomId, USERNAME_PATTERN, type Session, type Template, type TemplateCard } from "@trophybase/core";
import { TEMPLATES } from "@trophybase/templates";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { api, hub, serverInfo, type HubHealth } from "../lib/api.ts";
import { CompClient } from "../lib/client.ts";
import { saveSession } from "../lib/db.ts";
import { plural } from "../lib/format.ts";
import { useTask } from "../lib/hooks.ts";
import { fromAccess, type AccessExport } from "../lib/import-access.ts";
import { Button, Check, Field, Input, PickFile, Problem } from "../ui.tsx";

interface Choice {
  name: string;
  docs: Template["docs"];
  /** Marks from an old competition, offered separately. */
  marks?: Template["docs"];
}

const count = (docs: Template["docs"], entity: string) => docs.filter((d) => d.entity === entity).length;

export function NewPage() {
  const [, go] = useLocation();
  const [server, setServer] = useState<HubHealth | null>(null);
  const [gallery, setGallery] = useState<TemplateCard[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const loading = useTask();
  const task = useTask();
  const [form, setForm] = useState({ name: "", code: randomId(5).toUpperCase(), owner: "", username: "", password: "", createKey: "", marks: false });
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });

  useEffect(() => {
    serverInfo().then(setServer, () => {});
    api<TemplateCard[]>("/api/templates").then(setGallery, () => {});
  }, []);

  const pick = (id: string, get: () => Promise<Choice>) =>
    loading.run(async () => {
      const c = await get();
      setPicked(id);
      setChoice(c);
      set({ name: form.name || (id === "blank" ? "" : c.name), marks: !!c.marks?.length });
      setTimeout(() => document.getElementById("details")?.scrollIntoView({ behavior: "smooth" }), 50);
    });

  const problem = useMemo(() => {
    if (!CODE_PATTERN.test(form.code)) return "The code must be 3 to 12 letters and digits.";
    if (form.username && !USERNAME_PATTERN.test(form.username)) return "Usernames use lower-case letters, digits, dots and dashes.";
    if (form.password && form.password.length < MIN_PASSWORD) return `The password needs at least ${MIN_PASSWORD} characters.`;
    return null;
  }, [form]);

  const create = () =>
    task.run(async () => {
      // Teams from an old file only make sense together with its marks.
      const docs = form.marks ? choice!.docs : choice!.docs.filter((d) => d.entity !== "team");
      const session = await api<Session>("/api/comps", {
        body: { name: form.name, code: form.code, createKey: form.createKey, owner: { name: form.owner, username: form.username, password: form.password }, docs },
        timeout: 60_000,
      });
      const saved = await saveSession(session);
      if (form.marks && choice!.marks?.length) {
        const client = new CompClient(saved);
        await client.putAll(choice!.marks.map((m) => ({ entity: m.entity, key: m.key, data: m.data })));
        client.close();
      }
      go(`/c/${encodeURIComponent(saved.sid)}/setup`, { replace: true });
    });

  const card = (id: string, t: { name: string; summary: string; author?: string }, get: () => Promise<Choice>, extra?: string) => (
    <button key={id} type="button" className="card" aria-pressed={picked === id} disabled={loading.busy} onClick={() => pick(id, get)}>
      <strong>{t.name}</strong>
      <span className="small soft">{t.summary}</span>
      {extra ? <span className="small">{extra}</span> : null}
    </button>
  );

  return (
    <main className="page">
      <Link href="/app">← Start</Link>
      <h1>New competition</h1>
      <section className="stack">
        <h2>Choose what to start from</h2>
        <div className="cards">
          {TEMPLATES.map((t) =>
            card(t.id, t, async () => ({ name: t.name, docs: t.docs }), t.id === "blank" ? undefined : `${plural(count(t.docs, "activity"), "activity", "activities")}, ${plural(count(t.docs, "trophy"), "trophy", "trophies")}`),
          )}
        </div>
        {gallery.length ? (
          <>
            <h3>Shared by other organisers</h3>
            <div className="cards">
              {gallery.map((t) =>
                card(t.id, t, async () => {
                  const full = await api<Template>(`/api/templates/${t.id}`);
                  return { name: full.name, docs: full.docs };
                }, t.author ? `By ${t.author}` : undefined),
              )}
            </div>
          </>
        ) : null}
        <div className="row">
          <PickFile
            label="Open a template file"
            accept=".json"
            disabled={loading.busy}
            onFile={(f) =>
              pick("file", async () => {
                const t = JSON.parse(await f.text()) as Template | AccessExport;
                if (t.format === "trophybase.access/1") return fromAccess(t);
                if (t.format !== "trophybase.template/1") throw new Error("That is not a TrophyBase template.");
                return { name: t.name, docs: t.docs };
              })
            }
          />
          {server?.local ? (
            <PickFile label={loading.busy ? "Reading…" : "Import an old Access file (.accdb)"} accept=".accdb,.mdb" disabled={loading.busy} onFile={(f) => pick("access", async () => fromAccess(await hub<AccessExport>("access", f)))} />
          ) : null}
          {picked === "file" || picked === "access" ? <span className="tag tag-good">{choice!.name} is ready</span> : null}
        </div>
        <Problem>{loading.error}</Problem>
      </section>

      {choice ? (
        <form
          id="details"
          className="panel stack"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <h2>Details</h2>
          <div className="cols">
            <Field label="Competition name">
              <Input required value={form.name} placeholder="Kon-Tiki 2027 Raft" onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <Field label="Code for judges" hint="People type this to join.">
              <Input required value={form.code} maxLength={12} autoComplete="off" onChange={(e) => set({ code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })} />
            </Field>
          </div>
          {choice.marks ? (
            <Check
              label={`Also bring in ${plural(count(choice.docs, "team"), "team")} and ${plural(choice.marks.length, "mark")}`}
              hint="Leave this off to reuse only the activities and trophies for a new year."
              checked={form.marks}
              onChange={(marks) => set({ marks })}
            />
          ) : null}
          <h3>Your account</h3>
          <div className="cols">
            <Field label="Your name">
              <Input required autoComplete="name" value={form.owner} onChange={(e) => set({ owner: e.target.value })} />
            </Field>
            <Field label="Username">
              <Input required autoComplete="username" autoCapitalize="none" value={form.username} onChange={(e) => set({ username: e.target.value.toLowerCase().trim() })} />
            </Field>
            <Field label="Password" hint="Keep it safe: nobody else can reset the first owner.">
              <Input required type="password" autoComplete="new-password" value={form.password} onChange={(e) => set({ password: e.target.value })} />
            </Field>
            {server?.createKeyNeeded ? (
              <Field label="Organiser key" hint="From whoever runs this server.">
                <Input required type="password" autoComplete="off" value={form.createKey} onChange={(e) => set({ createKey: e.target.value })} />
              </Field>
            ) : null}
          </div>
          <Problem>{problem ?? task.error}</Problem>
          <div>
            <Button kind="main" big type="submit" disabled={task.busy || !!problem}>
              {task.busy ? "Creating…" : "Create competition"}
            </Button>
          </div>
        </form>
      ) : null}
    </main>
  );
}
