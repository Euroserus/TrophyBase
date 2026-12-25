import { CODE_PATTERN, MIN_PASSWORD, randomId, USERNAME_PATTERN, type AccountStatus, type Section, type Session, type Template, type TemplateCard } from "@trophybase/core";
import { TEMPLATES } from "@trophybase/templates";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { accountCall, appDownload, suggestUsername, useAccount } from "../lib/account.ts";
import { api, hub, serverInfo, type HubHealth } from "../lib/api.ts";
import { CompClient } from "../lib/client.ts";
import { saveSession } from "../lib/db.ts";
import { plural } from "../lib/format.ts";
import { useTask } from "../lib/hooks.ts";
import { fromAccess, type AccessExport } from "../lib/import-access.ts";
import { onScoringPc } from "../lib/place.ts";
import { SectionMark } from "../icons.tsx";
import { Button, Check, Field, Icon, Input, MoreOptions, Notice, PickFile, Problem } from "../ui.tsx";
import "./account.css";
import { SiteBar } from "./site.tsx";

interface Choice {
  name: string;
  docs: Template["docs"];
  /** Marks from an old competition, offered separately. */
  marks?: Template["docs"];
}

/** What was chosen, kept in this tab while somebody signs in or waits for approval. Never the password. */
interface Draft {
  picked: string;
  choice: Choice;
  name: string;
  code: string;
  marks: boolean;
}
const DRAFT = "tb:new";
const readDraft = (): Draft | null => {
  try {
    return onScoringPc ? null : (JSON.parse(sessionStorage.getItem(DRAFT) ?? "null") as Draft | null);
  } catch {
    return null;
  }
};
const keepDraft = (draft: Draft | null) => {
  try {
    if (draft) sessionStorage.setItem(DRAFT, JSON.stringify(draft));
    else sessionStorage.removeItem(DRAFT);
  } catch {} // too big, or no storage: they choose again
};

const count = (docs: Template["docs"], entity: string) => docs.filter((d) => d.entity === entity).length;

export function NewPage() {
  const [, go] = useLocation();
  const [server, setServer] = useState<HubHealth | null>(null);
  const [gallery, setGallery] = useState<TemplateCard[]>([]);
  const [draft] = useState(readDraft);
  const [picked, setPicked] = useState<string | null>(draft?.picked ?? null);
  const [choice, setChoice] = useState<Choice | null>(draft?.choice ?? null);
  const loading = useTask();
  const task = useTask();
  const [form, setForm] = useState({ name: draft?.name ?? "", code: draft?.code ?? randomId(5).toUpperCase(), owner: "", username: "", password: "", marks: draft?.marks ?? false });
  const set = (change: Partial<typeof form>) => setForm((f) => ({ ...f, ...change }));

  const { account, phase } = useAccount();
  const website = !onScoringPc && server?.kind !== "hub";
  // When the account cannot be asked for, the server decides once they press the button.
  const mayCreate = !website || phase === "failed" || server?.accountNeeded === false || account?.status === "approved";
  const filled = useRef(false);
  useEffect(() => {
    if (!website || !account || filled.current) return;
    filled.current = true;
    setForm((f) => ({ ...f, owner: f.owner || account.name, username: f.username || suggestUsername(account.name) }));
  }, [website, account]);
  useEffect(() => {
    if (website && picked && choice) keepDraft({ picked, choice, name: form.name, code: form.code, marks: form.marks });
  }, [website, picked, choice, form.name, form.code, form.marks]);
  useEffect(() => {
    if (draft) document.getElementById("details")?.scrollIntoView();
  }, []);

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
      const body = { name: form.name, code: form.code, owner: { name: form.owner, username: form.username, password: form.password }, docs };
      const session = website ? await accountCall<Session>("comps", body) : await api<Session>("/api/comps", { body, timeout: 60_000 });
      const saved = await saveSession(session);
      if (form.marks && choice!.marks?.length) {
        const client = new CompClient(saved);
        await client.putAll(choice!.marks.map((m) => ({ entity: m.entity, key: m.key, data: m.data })));
        client.close();
      }
      keepDraft(null);
      go(`/c/${encodeURIComponent(saved.sid)}/setup`, { replace: true });
    });

  const card = (id: string, t: { name: string; summary: string; author?: string; docs?: Template["docs"] }, get: () => Promise<Choice>, extra?: string) => (
    <button key={id} type="button" className="card" aria-pressed={picked === id} disabled={loading.busy} onClick={() => pick(id, get)}>
      <strong className="with-mark">
        <Icon name={id === "blank" ? "plus" : "template"} />
        {t.name}
      </strong>
      <span className="small soft">{t.summary}</span>
      {t.docs && id !== "blank" ? (
        <span className="row" style={{ gap: ".3rem" }}>
          {t.docs.flatMap((d) => (d.entity === "section" ? [<SectionMark key={d.key} section={d.data as Section} small />] : []))}
        </span>
      ) : null}
      {extra ? <span className="small">{extra}</span> : null}
    </button>
  );

  return (
    <>
    <SiteBar />
    <main className="page">
      <h1>New competition</h1>
      {mayCreate || phase !== "ready" ? null : account?.status === "pending" ? (
        <Notice kind="warn">Your account waits for approval. You can choose and prepare here, and put the competition online after that.</Notice>
      ) : account ? (
        <Notice kind="bad">Your account is blocked, so you cannot put new competitions online.</Notice>
      ) : (
        <Notice
          action={
            <Link href="/account?next=/new" className="btn">
              Sign in
            </Link>
          }
        >
          Look around freely. To put a competition online you need an approved account.
        </Notice>
      )}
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
        <MoreOptions label="From a file" used={picked === "file" || picked === "access"}>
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
        </MoreOptions>
        <Problem>{loading.error}</Problem>
      </section>

      {choice ? (
        <form
          id="details"
          className="panel stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (mayCreate) void create();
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
          {mayCreate ? (
            <>
              <div>
                <h3>Your sign-in for this competition</h3>
                {website ? <p className="soft">You use it on phones and scoring PCs, also without internet. It is separate from your TrophyBase account.</p> : null}
              </div>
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
              </div>
              <Problem>{problem ?? task.error}</Problem>
              <div>
                <Button kind="main" icon="check" big type="submit" disabled={task.busy || !!problem}>
                  {task.busy ? "Creating…" : "Create competition"}
                </Button>
              </div>
            </>
          ) : phase === "loading" ? null : (
            <NextStep status={account?.status} />
          )}
        </form>
      ) : null}
    </main>
    </>
  );
}

/** In place of the last part of the form, for people who may not put competitions online yet. */
function NextStep({ status }: { status: AccountStatus | undefined }) {
  const step = (title: string, text: string, action: ReactNode) => (
    <li className="ac-step">
      <p className="ac-main">
        <strong>{title}</strong>
        <span>{text}</span>
      </p>
      {action}
    </li>
  );
  return (
    <ul className="ac-rows">
      {status === "blocked"
        ? null
        : status === "pending"
          ? step(
              "Put it online",
              "An administrator still has to approve your account. This tab keeps what you chose.",
              <Link className="btn" href="/account">
                See your account
              </Link>,
            )
          : step(
              "Put it online",
              "Judges can then score from anywhere with a signal. What you chose here is kept while you sign in.",
              <span className="row">
                <Link className="btn" href="/account?create&next=/new">
                  Create an account
                </Link>
                <Link className="btn btn-main" href="/account?next=/new">
                  Sign in
                </Link>
              </span>,
            )}
      {step(
        "Run it on your own PC",
        "The desktop app needs no account and no internet.",
        <a className="btn" href={appDownload}>
          Get the app
        </a>,
      )}
    </ul>
  );
}
