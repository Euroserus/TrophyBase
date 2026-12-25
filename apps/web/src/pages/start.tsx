import type { OnlineComp } from "@trophybase/core";
import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { openOnline, useAccount, useLoad } from "../lib/account.ts";
import { hub, serverInfo, type HubHealth } from "../lib/api.ts";
import { savedSessions, type SavedSession } from "../lib/db.ts";
import { ago } from "../lib/format.ts";
import { usePreference, useTask } from "../lib/hooks.ts";
import { useInstall } from "../lib/install.ts";
import { atScoringPc, installed, onScoringPc } from "../lib/place.ts";
import { Support } from "../lib/support.tsx";
import { Button, Confirm, Empty, Fold, Icon, IconButton, Input, MoreOptions, Notice, PageHead, PickFile, Problem, type IconName } from "../ui.tsx";
import "./account.css";
import { CompCard } from "./comp-card.tsx";
import { PcOverview } from "./pc.tsx";
import { SiteBar } from "./site.tsx";

export function StartPage() {
  const [sessions, setSessions] = useState<SavedSession[] | null>(null);
  const [server, setServer] = useState<HubHealth | null>(null);
  const [storageError, setStorageError] = useState(false);
  const [code, setCode] = useState("");
  const { account, phase } = useAccount();
  const [, go] = useLocation();
  const load = () => savedSessions().then(setSessions, () => setStorageError(true));
  useEffect(() => {
    void load();
    serverInfo().then(setServer, () => {});
  }, []);
  const mayCreate = server?.kind === "cloud" || server?.local;
  const joined = new Set(sessions?.map((s) => s.code));
  const others = server?.comps?.filter((c) => !joined.has(c.code)) ?? [];

  const lists = (
    <>
      {sessions?.length ? (
        <ul className="comps">
          {sessions.map((s) => (
            <CompCard key={s.sid} session={s} onGone={load} />
          ))}
        </ul>
      ) : null}

      {account?.status === "approved" && sessions ? <Online key={account.id} here={new Set(sessions.map((s) => s.compId))} /> : null}

      {others.length ? (
        <section className="stack">
          <h2>On this scoring PC</h2>
          <ul className="list">
            {others.map((c) => (
              <li key={c.code}>
                <Link className="item" href={`/join/${c.code}`}>
                  <span className="mark">
                    <Icon name="trophy" />
                  </span>
                  <span className="item-main">
                    <strong>{c.name}</strong>
                    <span>{c.code}</span>
                  </span>
                  <span className="btn btn-small">
                    <Icon name="signIn" />
                    Sign in
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
  // The scoring PC does without this: everything on it is in the lists already.
  const join = (
    <>
      <p className="soft">Scan the QR code on your judge badge with your phone's camera, or type the competition code.</p>
      <form
        className="stack-s"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.length >= 3) go(`/join/${code.toUpperCase()}`);
        }}
      >
        <div className="row row-tight">
          <div className="grow">
            <Input className="input code-input" aria-label="Competition code" placeholder="CODE" autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={12} value={code} onChange={(e) => setCode(e.target.value.replace(/[^a-z0-9]/gi, ""))} />
          </div>
          <Button kind="main" big type="submit" disabled={code.length < 3}>
            Join
            <Icon name="right" />
          </Button>
        </div>
        <div>
          <Button icon="results" disabled={code.length < 3} onClick={() => go(`/r/${code.toUpperCase()}`)}>
            Only see the results
          </Button>
        </div>
      </form>
    </>
  );
  const create = mayCreate ? (
    <section className="panel stack">
      <h2>Run a competition</h2>
      <p className="soft">Start from Kon-Tiki, Beaver Rose, Gordon Shield or an old Access file, then change anything you like.</p>
      <div>
        <Link className="btn btn-main" href="/new">
          <Icon name="plus" />
          New competition
        </Link>
      </div>
      {server?.local ? (
        <MoreOptions label="Bring one from the website or a backup">
          <div className="row">
            <LocalTools onDone={() => location.reload()} />
          </div>
        </MoreOptions>
      ) : null}
    </section>
  ) : null;

  return (
    <>
      <SiteBar />
      <main className="page">
        {storageError ? (
          <Notice kind="bad">This browser cannot store marks, probably because it is in private mode. Open TrophyBase in a normal window before scoring.</Notice>
        ) : null}
        {sessions?.length ? (
          <PageHead title="Your competitions" />
        ) : sessions || storageError ? (
          <PageHead title="Welcome to TrophyBase">Scoring for Scout competitions that keeps working without internet.</PageHead>
        ) : null}
        {account?.status === "pending" ? (
          <Notice kind="warn" action={<Link className="btn btn-small" href="/account">See your account</Link>}>
            Your account waits for approval. You can already judge and score.
          </Notice>
        ) : null}

        {(server?.local ?? atScoringPc) ? (
          <PcOverview>
            {lists}
            {create}
          </PcOverview>
        ) : sessions?.length ? (
          <>
            {lists}
            <Install />
            <div className="folds">
              <Fold icon="badge" title="Join another competition">
                {join}
              </Fold>
              {mayCreate ? <Go icon="plus" title="New competition" text="From a template or a file" href="/new" /> : null}
            </div>
          </>
        ) : (
          <>
            {lists}
            <Install />
            <div className="pair">
              <section className="panel stack">
                <h2>Judge or score</h2>
                {join}
              </section>
              {create}
            </div>
            {phase === "ready" && !account ? <Go icon="user" title="Sign in" text="For organisers with competitions online" href="/account" /> : null}
          </>
        )}
        {sessions && !sessions.length && !server ? <Empty icon="offline" title="No connection">Connect to the internet or the venue Wi-Fi to sign in for the first time.</Empty> : null}
        <footer className="site-foot small soft">
          <span>
            <Support />
          </span>
          <a href="https://github.com/Euroserus/TrophyBase/blob/main/docs/event-guide.md" target="_blank" rel="noopener noreferrer">
            How to run an event
          </a>
          {installed || onScoringPc ? null : <Link href="/">About TrophyBase</Link>}
        </footer>
      </main>
    </>
  );
}

/** One line that leads to another page. */
const Go = ({ icon, title, text, href }: { icon: IconName; title: string; text: string; href: string }) => (
  <Link className="panel fold-link" href={href}>
    <Icon name={icon} />
    <span>
      <strong>{title}</strong>
      <span>{text}</span>
    </span>
    <Icon name="right" />
  </Link>
);

/** Judges who open the app from their home screen find it again when there is no signal. */
function Install() {
  const way = useInstall();
  const [asked, setAsked] = usePreference("install-asked", false);
  if (!way || asked) return null;
  return (
    <section className="panel install">
      <Icon name="phone" />
      <div>
        <h2>Keep it on your home screen</h2>
        <p className="soft">
          {way.how === "button"
            ? "It opens like any other app, also without a signal."
            : "Tap Share, then Add to Home Screen. An iPhone keeps that app apart from the browser, so sign in to your competition there."}
        </p>
        {way.how === "button" ? (
          <Button icon="download" onClick={() => void way.install()}>
            Install
          </Button>
        ) : null}
      </div>
      <IconButton icon="close" label="Do not show this again" onClick={() => setAsked(true)} />
    </section>
  );
}

/** Competitions this account made on another device. Nothing is shown when they cannot be asked for. */
function Online({ here }: { here: Set<string> }) {
  const { data } = useLoad<OnlineComp[]>("account/comps");
  const [, go] = useLocation();
  const task = useTask();
  const list = data?.filter((c) => !here.has(c.id)) ?? [];
  if (!list.length) return null;
  return (
    <section className="stack">
      <h2>Online, not on this device yet</h2>
      <ul className="list">
        {list.map((c) => (
          <li key={c.id}>
            <button type="button" className="item" disabled={task.busy} onClick={() => void task.run(async () => go(`/c/${encodeURIComponent((await openOnline(c)).sid)}/`))}>
              <span className="mark">
                <Icon name="cloud" />
              </span>
              <span className="item-main">
                <strong>{c.name}</strong>
                <span>
                  {c.code}, created {ago(c.createdAt)}
                </span>
              </span>
              <span className="btn btn-small">Open</span>
            </button>
          </li>
        ))}
      </ul>
      <Problem>{task.error}</Problem>
    </section>
  );
}

/** Bringing a competition onto the scoring PC. */
function LocalTools({ onDone }: { onDone: () => void }) {
  const [linking, setLinking] = useState(false);
  const [form, setForm] = useState({ url: "https://trophybase.org", code: "", username: "", password: "" });
  const task = useTask();
  const field = (k: keyof typeof form) => ({ value: form[k], onChange: (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value }) });
  return (
    <>
      <Button icon="cloud" onClick={() => setLinking(true)}>Bring one down from the cloud</Button>
      <PickFile
        label="Restore a backup file"
        accept=".json"
        disabled={task.busy}
        onFile={(f) => task.run(async () => hub("restore", JSON.parse(await f.text()))).then((ok) => ok && onDone())}
      />
      {!linking ? <Problem>{task.error}</Problem> : null}
      {linking ? (
        <Confirm
          title="Bring a competition down from the cloud"
          action={task.busy ? "Connecting…" : "Connect"}
          busy={task.busy}
          error={task.error}
          onClose={() => setLinking(false)}
          onConfirm={() => task.run(() => hub("link", form)).then((ok) => ok && onDone())}
        >
          <p className="soft">This PC keeps a full copy and stays in step whenever there is internet. You need to be an owner.</p>
          <Input aria-label="Cloud address" placeholder="https://trophybase.org" {...field("url")} />
          <Input aria-label="Competition code" placeholder="Competition code" autoCapitalize="characters" {...field("code")} />
          <Input aria-label="Username" placeholder="Your username" autoComplete="username" {...field("username")} />
          <Input aria-label="Password" placeholder="Your password" type="password" autoComplete="current-password" {...field("password")} />
        </Confirm>
      ) : null}
    </>
  );
}
