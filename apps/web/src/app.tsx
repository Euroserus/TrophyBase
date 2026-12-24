import { Component, type ReactNode } from "react";
import { Route, Switch } from "wouter";
import { useOfflineApp } from "./lib/update.ts";
import { CompPage } from "./pages/comp.tsx";
import { HandoverPage } from "./pages/handover.tsx";
import { HomePage } from "./pages/home.tsx";
import { JoinPage } from "./pages/join.tsx";
import { NewPage } from "./pages/new.tsx";
import { PublicPage } from "./pages/public.tsx";
import { Button, Empty, Notice } from "./ui.tsx";

export function App() {
  const update = useOfflineApp();
  return (
    <Safe>
      {update ? (
        <div className="no-print">
          <Notice action={<Button onClick={update}>Update now</Button>}>A newer version of TrophyBase is ready.</Notice>
        </div>
      ) : null}
      <Switch>
        <Route path="/" component={HomePage} />
        <Route path="/join/:code?">{(p) => <JoinPage code={p.code} />}</Route>
        <Route path="/handover" component={HandoverPage} />
        <Route path="/new" component={NewPage} />
        <Route path="/r/:code">{(p) => <PublicPage code={p.code} />}</Route>
        <Route path="/c/:sid/*?">{(p) => <CompPage key={p.sid} sid={decodeURIComponent(p.sid)} />}</Route>
        <Route>
          <main className="page">
            <Empty title="There is no page here">
              <a href="/">Go to the start</a>
            </Empty>
          </main>
        </Route>
      </Switch>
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
