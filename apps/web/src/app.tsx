import { Component, lazy, Suspense, type ReactNode } from "react";
import { Redirect, Route, Switch } from "wouter";
import { onScoringPc, installed } from "./lib/place.ts";
import { useOfflineApp } from "./lib/update.ts";
import { CompPage } from "./pages/comp.tsx";
import { HandoverPage } from "./pages/handover.tsx";
import { JoinPage } from "./pages/join.tsx";
import { NewPage } from "./pages/new.tsx";
import { PublicPage } from "./pages/public.tsx";
import { StartPage } from "./pages/start.tsx";
import { Button, Empty, Notice } from "./ui.tsx";

const LandingPage = lazy(() => import("./pages/landing.tsx").then((m) => ({ default: m.LandingPage })));
const ProjectorPage = lazy(() => import("./pages/stage.tsx").then((m) => ({ default: m.ProjectorPage })));
const AdminPage = lazy(() => import("./pages/admin.tsx").then((m) => ({ default: m.AdminPage })));
const account = () => import("./pages/account.tsx");
const AccountPage = lazy(() => account().then((m) => ({ default: m.AccountPage })));
const ResetPage = lazy(() => account().then((m) => ({ default: m.ResetPage })));
const VerifyPage = lazy(() => account().then((m) => ({ default: m.VerifyPage })));
const LinkPage = lazy(() => account().then((m) => ({ default: m.LinkPage })));

export function App() {
  const update = useOfflineApp();
  return (
    <Safe>
      {update ? (
        <div className="no-print">
          <Notice action={<Button onClick={update}>Update now</Button>}>A newer version of TrophyBase is ready.</Notice>
        </div>
      ) : null}
      <Suspense>
      <Switch>
        <Route path="/">{onScoringPc || installed ? <Redirect to="/app" replace /> : <LandingPage />}</Route>
        <Route path="/app" component={StartPage} />
        <Route path="/account" component={AccountPage} />
        <Route path="/reset" component={ResetPage} />
        <Route path="/verify" component={VerifyPage} />
        <Route path="/link" component={LinkPage} />
        <Route path="/admin" component={AdminPage} />
        <Route path="/join/:code?">{(p) => <JoinPage code={p.code} />}</Route>
        <Route path="/handover" component={HandoverPage} />
        <Route path="/new" component={NewPage} />
        <Route path="/projector" component={ProjectorPage} />
        <Route path="/r/:code">{(p) => <PublicPage code={p.code} />}</Route>
        <Route path="/c/:sid/*?">{(p) => <CompPage key={p.sid} sid={decodeURIComponent(p.sid)} />}</Route>
        <Route>
          <main className="page">
            <Empty title="There is no page here">
              <a href="/app">Go to the start</a>
            </Empty>
          </main>
        </Route>
      </Switch>
      </Suspense>
    </Safe>
  );
}

/** Marks are stored before anything is drawn, so a fault in a screen never costs any. */
class Safe extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError = (error: Error) => ({ error });
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="page page-narrow">
        <h1>This screen stopped working</h1>
        <p>Your marks are safe on this device. Reload to carry on.</p>
        <Button kind="main" onClick={() => location.reload()}>
          Reload
        </Button>
        <pre className="small soft pre">{this.state.error.message}</pre>
      </main>
    );
  }
}
