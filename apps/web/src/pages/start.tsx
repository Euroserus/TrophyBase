import { ROLE_LABELS, type OnlineComp } from "@trophybase/core";
import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { openOnline, useAccount, useLoad } from "../lib/account.ts";
import { hub, serverInfo, type HubHealth } from "../lib/api.ts";
import { forgetSession, savedSessions, unsentCount, type SavedSession } from "../lib/db.ts";
import { ago, plural } from "../lib/format.ts";
import { useTask } from "../lib/hooks.ts";
import { atScoringPc } from "../lib/place.ts";
import { Support } from "../lib/support.tsx";
import { Button, Confirm, Empty, Icon, IconButton, Input, MoreOptions, Notice, PickFile, Problem } from "../ui.tsx";
import "./account.css";
import { PcOverview } from "./pc.tsx";

export function StartPage() {
  const [sessions, setSessions] = useState<SavedSession[] | null>(null);
  const [server, setServer] = useState<HubHealth | null>(null);
  const [storageError, setStorageError] = useState(false);
  const [code, setCode] = useState("");
  const { account } = useAccount();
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
        <section className="stack">
          <h2>Your competitions</h2>
          <ul className="list">
            {sessions.map((s) => (
              <SessionRow key={s.sid} session={s} onGone={load} />
            ))}
          </ul>
        </section>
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
    <section className="panel stack">
      <h2>Join a competition</h2>
      <p className="soft">Scan the QR code on your judge badge with your phone's camera, or type the competition code.</p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim()) go(`/join/${code.trim().toUpperCase()}`);
        }}
      >
        <div className="grow">
          <Input className="input code-input" aria-label="Competition code" placeholder="CODE" autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={12} value={code} onChange={(e) => setCode(e.target.value.replace(/[^a-z0-9]/gi, ""))} />
        </div>
        <Button kind="main" big type="submit" disabled={code.length < 3}>
          Join
          <Icon name="right" />
        </Button>
      </form>
    </section>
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
      <header className="hero">
        <div className="hero-in">
          <img src="/icon.svg" alt="" width="72" height="72" />
          <div>
            <h1>TrophyBase</h1>
            <p>Scoring for Scout competitions that keeps working without internet.</p>
          </div>
          <AccountChip />
        </div>
      </header>
      <main className="page">
        {storageError ? (
          <Notice kind="bad">This browser cannot store marks, probably because it is in private mode. Open TrophyBase in a normal window before scoring.</Notice>
        ) : null}

        {(server?.local ?? atScoringPc) ? (
          <PcOverview>
            {lists}
            {create}
          </PcOverview>
        ) : (
          <>
            {lists}
            {join}
            {create}
          </>
        )}
        {sessions && !sessions.length && !server ? <Empty icon="offline" title="No connection">Connect to the internet or the venue Wi-Fi to sign in for the first time.</Empty> : null}
        <p className="small soft">
          <Support />
        </p>
      </main>
    </>
  );
}

/** The organiser's account on the website, small: most people here only judge. */
function AccountChip() {
  const { phase, account } = useAccount();
  if (phase !== "ready") return null;
  return (
    <Link className="ac-chip" href="/account">
      <Icon name="user" />
      <span>{account ? account.name : "Sign in"}</span>
      {account?.status === "pending" ? <i>waiting</i> : null}
    </Link>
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

function SessionRow({ session: s, onGone }: { session: SavedSession; onGone: () => void }) {
  const [asking, setAsking] = useState<number | null>(null);
  const task = useTask();
  return (
    <li className="row">
      <Link className="item grow" href={`/c/${encodeURIComponent(s.sid)}/`}>
        <span className="mark">
          <Icon name="trophy" />
        </span>
        <span className="item-main">
          <strong>{s.name}</strong>
          <span>
            {s.me.name}, {ROLE_LABELS[s.me.role].name.toLowerCase()} · {s.code} · opened {ago(s.lastUsed)}
          </span>
        </span>
      </Link>
      <IconButton icon="remove" label={`Remove ${s.name} from this device`} onClick={async () => setAsking(await unsentCount(s.sid))} />
      {asking !== null ? (
        <Confirm
          title={`Remove ${s.name}?`}
          action="Remove from this device"
          danger
          busy={task.busy}
          error={task.error}
          onClose={() => setAsking(null)}
          onConfirm={() => task.run(() => forgetSession(s.sid)).then((ok) => ok && onGone())}
        >
          {asking ? (
            <Notice kind="bad">
              {plural(asking, "mark")} on this device never reached the server and will be lost. Open the competition and save a copy first.
            </Notice>
          ) : (
            <p>Everything on this device has been sent. You can sign in again at any time.</p>
          )}
        </Confirm>
      ) : null}
    </li>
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
