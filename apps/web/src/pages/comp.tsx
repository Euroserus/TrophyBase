import type { Session } from "@trophybase/core";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link, Redirect, Route, Router, Switch, useLocation } from "wouter";
import { api } from "../lib/api.ts";
import { CompClient } from "../lib/client.ts";
import { savedSessions, saveSession } from "../lib/db.ts";
import { plural } from "../lib/format.ts";
import { ClientContext, useAccess, useClient, useComp, useStatus, useTask } from "../lib/hooks.ts";
import { Button, Empty, Field, Icon, Input, Menu, Notice, Problem, type IconName } from "../ui.tsx";
import { ProgressPage, useAttention } from "./progress.tsx";
import { ResultsPage } from "./results.tsx";
import { SafetyPage } from "./safety.tsx";
import { ScorePages } from "./score.tsx";

const SetupPage = lazy(() => import("./setup.tsx").then((m) => ({ default: m.SetupPage })));
const PeoplePage = lazy(() => import("./people.tsx").then((m) => ({ default: m.PeoplePage })));
const PrintPage = lazy(() => import("./print.tsx").then((m) => ({ default: m.PrintPage })));
const StagePage = lazy(() => import("./stage.tsx").then((m) => ({ default: m.StagePage })));

export function CompPage({ sid }: { sid: string }) {
  const [client, setClient] = useState<CompClient | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let open: CompClient | null = null;
    let left = false;
    void savedSessions()
      .catch(() => [])
      .then(async (all) => {
        const session = all.find((s) => s.sid === sid);
        if (!session) return setMissing(true);
        const c = new CompClient(session);
        await c.open();
        if (left) return c.close();
        open = c;
        setClient(c);
      });
    return () => {
      left = true;
      open?.close();
    };
  }, [sid]);

  if (missing) return <Redirect to="~/app" />;
  if (!client) return null;
  return (
    <ClientContext.Provider value={client}>
      <Router base={`/c/${encodeURIComponent(sid)}`}>
        <Frame />
      </Router>
    </ClientContext.Provider>
  );
}

function Frame() {
  const { settings, activities, teams, conflicts } = useComp();
  const access = useAccess();
  const status = useStatus();
  const attention = useAttention();
  const [path] = useLocation();
  useEffect(() => {
    document.title = `${settings.name} · TrophyBase`;
  }, [settings.name]);

  if (path.startsWith("/stage")) {
    return (
      <Suspense>
        <StagePage />
      </Suspense>
    );
  }

  // Before there are teams and activities, these pages would only say that they are empty.
  const begun = (activities.length > 0 && teams.length > 0) || conflicts.length > 0;
  const all: { to: string; label: string; icon: IconName; show: boolean; count?: number }[] = [
    { to: "/score", label: "Score", icon: "score", show: true },
    { to: "/progress", label: "Progress", icon: "progress", show: begun && (access.seesAll || access.at("head")), count: attention.total },
    { to: "/results", label: "Results", icon: "results", show: begun && access.seesAll },
    { to: "/setup", label: "Set up", icon: "setup", show: access.at("admin") },
  ];
  const rest: typeof all = [
    { to: "/people", label: "People", icon: "people", show: access.at("head") },
    { to: "/print", label: "Print", icon: "print", show: access.at("scorer") },
    { to: "/safety", label: "Backup", icon: "backup", show: true },
  ];
  const nav = all.filter((n) => n.show);
  const more = rest.filter((n) => n.show);
  const link = (n: (typeof all)[number], className?: string) => (
    <Link key={n.to} href={n.to} className={className} aria-current={path.startsWith(n.to) ? "page" : undefined}>
      <Icon name={n.icon} />
      <span>{n.label}</span>
      {n.count ? <span className="count">{n.count}</span> : null}
    </Link>
  );
  const here = more.find((n) => path.startsWith(n.to));
  const start = access.at("admin") && !activities.length ? "/setup" : "/score";

  return (
    <>
      <div className="bar">
        <div className="bar-in">
          <div className="bar-id">
            <Link href="~/app" aria-label="All competitions" title="All competitions">
              <Icon name="left" />
              <img src="/icon.svg" alt="" width="28" height="28" />
            </Link>
            {settings.accent ? <span className="comp-mark" style={{ "--comp": settings.accent } as object} /> : null}
            <h1>{settings.name}</h1>
          </div>
          <nav className="nav" aria-label="Sections">
            {nav.map((n) => link(n, "nav-item"))}
            {more.length > 1 ? (
              <Menu className="nav-item" label={here?.label ?? "More"} icon={here?.icon ?? "more"} current={!!here}>
                {more.map((n) => link(n))}
              </Menu>
            ) : (
              more.map((n) => link(n, "nav-item"))
            )}
          </nav>
          <SyncPill />
        </div>
      </div>
      <Alerts />
      {status.phase === "loading" ? null : (
        <Suspense>
          <Switch>
            <Route path="/score/*?">
              <ScorePages />
            </Route>
            {access.seesAll || access.at("head") ? <Route path="/progress" component={ProgressPage} /> : null}
            {access.seesAll ? <Route path="/results/:trophy?">{(p) => <ResultsPage open={p.trophy} />}</Route> : null}
            {access.at("admin") ? <Route path="/setup/*?" component={SetupPage} /> : null}
            {access.at("head") ? <Route path="/people" component={PeoplePage} /> : null}
            {access.at("scorer") ? <Route path="/print/*?" component={PrintPage} /> : null}
            <Route path="/safety" component={SafetyPage} />
            <Route>{activities.length || status.phase !== "sending" ? <Redirect to={start} replace /> : <Fetching />}</Route>
          </Switch>
        </Suspense>
      )}
    </>
  );
}

const Fetching = () => (
  <main className="page">
    <Empty title="Fetching the competition…">This is only needed once on this device.</Empty>
  </main>
);

function SyncPill() {
  const s = useStatus();
  const unsafe = !!s.storageError;
  const text = unsafe
    ? "Not saving"
    : s.phase === "signed-out"
      ? "Signed out"
      : s.phase === "offline" || s.phase === "trouble"
        ? s.waiting
          ? `Offline, ${s.waiting} kept here`
          : "Offline"
        : s.waiting
          ? `Sending ${s.waiting}`
          : s.phase === "synced"
            ? "All sent"
            : "Connecting";
  const icon = unsafe || s.phase === "signed-out" ? "bad" : s.phase === "offline" || s.phase === "trouble" ? "offline" : s.waiting || s.phase !== "synced" ? "sending" : "synced";
  return (
    <Link href="/safety" className={`pill pill-${unsafe ? "unsafe" : s.phase === "synced" && s.waiting ? "sending" : s.phase}`} role="status">
      <Icon name={icon} />
      {text}
    </Link>
  );
}

function Alerts() {
  const s = useStatus();
  const { settings } = useComp();
  const access = useAccess();
  return (
    <div className="alerts no-print">
      {s.storageError ? (
        <Notice kind="bad">
          <strong>This device cannot store marks.</strong> Write them on paper until this is fixed. Free up space, or open TrophyBase in a normal browser window. ({s.storageError})
        </Notice>
      ) : null}
      {s.phase === "signed-out" ? <SignInAgain /> : null}
      {s.refused.length ? (
        <Notice kind="warn" action={<Link className="btn btn-small" href="/safety">See why</Link>}>
          {plural(s.refused.length, "mark was", "marks were")} not accepted by the server.
        </Notice>
      ) : null}
      {settings.frozen && access.at("judge") && !access.at("admin") ? <Notice kind="warn">Marks are frozen. Ask an admin if something still has to change.</Notice> : null}
    </div>
  );
}

function SignInAgain() {
  const client = useClient();
  const status = useStatus();
  const [password, setPassword] = useState("");
  const task = useTask();
  const { me, code } = client.session;
  if (me.site) {
    return (
      <Notice kind="bad" action={<Link className="btn btn-small" href="~/admin">Administration</Link>}>
        {status.message ?? "You were signed out."} Open this competition again from the Administration page. {status.waiting ? `${plural(status.waiting, "mark is", "marks are")} safe on this device.` : ""}
      </Notice>
    );
  }
  return (
    <form
      className="panel stack"
      onSubmit={(e) => {
        e.preventDefault();
        void task.run(async () => {
          const s = await api<Session>("/api/login", { body: { code, username: me.username, password } });
          if (s.me.id !== me.id) throw new Error("That is a different account.");
          await saveSession(s);
          location.reload();
        });
      }}
    >
      <Notice kind="bad">
        {status.message ?? "You were signed out."} {status.waiting ? `${plural(status.waiting, "mark is", "marks are")} safe on this device and will be sent once you sign in.` : ""}
      </Notice>
      <div className="row">
        <div className="grow">
          <Field label={`Password for ${me.username}`}>
            <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
        </div>
        <Button kind="main" type="submit" disabled={task.busy || !password}>
          Sign in
        </Button>
      </div>
      <p className="small soft">Or scan a new QR badge on this device.</p>
      <Problem>{task.error}</Problem>
    </form>
  );
}
