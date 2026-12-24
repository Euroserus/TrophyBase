import type { Session } from "@trophybase/core";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link, Redirect, Route, Router, Switch, useLocation } from "wouter";
import { api } from "../lib/api.ts";
import { CompClient } from "../lib/client.ts";
import { savedSessions, saveSession } from "../lib/db.ts";
import { plural } from "../lib/format.ts";
import { ClientContext, useAccess, useClient, useComp, useStatus, useTask } from "../lib/hooks.ts";
import { Button, Empty, Field, Input, Notice, Problem } from "../ui.tsx";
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
  const { settings, activities } = useComp();
  const access = useAccess();
  const status = useStatus();
  const attention = useAttention();
  const [path] = useLocation();
  const accent = settings.accent;
  useEffect(() => {
    if (!accent || !/^#[0-9a-f]{6}$/i.test(accent)) return;
    const root = document.documentElement.style;
    root.setProperty("--accent", accent);
    root.setProperty("--accent-ink", readableOn(accent));
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", accent);
    return () => {
      root.removeProperty("--accent");
      root.removeProperty("--accent-ink");
    };
  }, [accent]);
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

  const nav: [string, string, number?][] = [
    ["/score", "Score"],
    ...(access.seesAll
      ? ([
          ["/progress", "Progress", attention.total],
          ["/results", "Results"],
        ] as [string, string, number?][])
      : []),
    ...(access.at("admin")
      ? ([
          ["/setup", "Set up"],
          ["/people", "People"],
        ] as [string, string][])
      : []),
    ...(access.at("scorer") ? ([["/print", "Print"]] as [string, string][]) : []),
    ["/safety", "Backup"],
  ];
  const start = access.at("admin") && !activities.length ? "/setup" : "/score";

  return (
    <>
      <div className="bar">
        <div className="bar-in">
          <Link href="~/app" aria-label="All competitions">
            <img src="/icon.svg" alt="" width="36" height="36" />
          </Link>
          <h1>{settings.name}</h1>
          <SyncPill />
        </div>
        <nav className="nav" aria-label="Sections">
          {nav.map(([href, label, count]) => (
            <Link key={href} href={href} aria-current={path.startsWith(href) ? "page" : undefined}>
              {label}
              {count ? <span className="count">{count}</span> : null}
            </Link>
          ))}
        </nav>
      </div>
      <Alerts />
      {status.phase === "loading" ? null : (
        <Suspense>
          <Switch>
            <Route path="/score/*?">
              <ScorePages />
            </Route>
            {access.seesAll ? <Route path="/progress" component={ProgressPage} /> : null}
            {access.seesAll ? <Route path="/results/:trophy?">{(p) => <ResultsPage open={p.trophy} />}</Route> : null}
            {access.at("admin") ? <Route path="/setup/*?" component={SetupPage} /> : null}
            {access.at("admin") ? <Route path="/people" component={PeoplePage} /> : null}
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
  return (
    <Link href="/safety" className={`pill pill-${unsafe ? "unsafe" : s.phase === "synced" && s.waiting ? "sending" : s.phase}`} role="status">
      {text}
    </Link>
  );
}

function Alerts() {
  const s = useStatus();
  const { settings } = useComp();
  const access = useAccess();
  const wide = { maxWidth: "72rem", margin: "0 auto", padding: ".75rem 1rem 0" };
  return (
    <div className="stack-s no-print" style={wide}>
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

/** Black or white, whichever reads better on the competition's colour. */
function readableOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (light + 0.05) >= (light + 0.05) / 0.05 ? "#ffffff" : "#000000";
}
