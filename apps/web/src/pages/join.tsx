import type { PublicPage, Session } from "@trophybase/core";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { api, ApiError, messageOf } from "../lib/api.ts";
import { saveSession, savedSessions } from "../lib/db.ts";
import { useTask } from "../lib/hooks.ts";
import { Button, Field, Input, Notice, PageHead, Problem } from "../ui.tsx";

/** What a QR badge holds, after the # so that it never reaches a server log. */
export const badgeLink = (origin: string, code: string, memberId: string, secret: string) => `${origin}/join/${code}#${memberId}.${secret}`;

export function JoinPage({ code: given }: { code?: string }) {
  const code = (given ?? "").toUpperCase();
  const [, go] = useLocation();
  const [comp, setComp] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const task = useTask();
  const badge = useRef(/^#([a-z0-9]+)\.([0-9a-f]+)$/.exec(location.hash));
  const used = useRef(false);

  const signIn = (body: object) =>
    task.run(async () => {
      const session = await api<Session>("/api/login", { body: { code, ...body } });
      const saved = await saveSession(session).catch((e) => {
        throw new Error(`This browser cannot store marks (${messageOf(e)}). Open TrophyBase in a normal window, not a private one.`);
      });
      go(`/c/${encodeURIComponent(saved.sid)}/`, { replace: true });
    });

  useEffect(() => {
    if (badge.current && !used.current) {
      used.current = true;
      const [, memberId, secret] = badge.current;
      history.replaceState(null, "", location.pathname);
      void (async () => {
        // Scanning the same badge again should open the app, even with no signal.
        const known = (await savedSessions().catch(() => [])).find((s) => s.me.id === memberId && s.code === code);
        const ok = await signIn({ memberId, secret });
        if (!ok && known) go(`/c/${encodeURIComponent(known.sid)}/`, { replace: true });
      })();
    }
    api<PublicPage>(`/api/public/${code}`).then(
      (p) => setComp(p.name),
      (e) => setMissing(e instanceof ApiError && e.status === 404),
    );
  }, [code]);

  return (
    <main className="page page-narrow">
      <PageHead
        back={
          <Link className="crumb" href="/app">
            ← Start
          </Link>
        }
        title={comp ?? "Sign in"}
      >
        Competition code {code}
      </PageHead>
      {missing ? <Notice kind="warn">There is no competition with this code here. Check the code with the organisers.</Notice> : null}
      {badge.current && task.busy ? <Notice>Signing you in with your badge…</Notice> : null}
      <form
        className="panel stack"
        onSubmit={(e) => {
          e.preventDefault();
          void signIn({ username, password });
        }}
      >
        <Field label="Username">
          <Input autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(e) => setUsername(e.target.value)} />
        </Field>
        <Field label="Password">
          <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Problem>{task.error}</Problem>
        <Button kind="main" icon="signIn" big type="submit" disabled={task.busy || missing}>
          {task.busy ? "Signing in…" : "Sign in"}
        </Button>
        <p className="small soft">You stay signed in on this device, and can score without a connection after this.</p>
      </form>
      <p className="small">
        <Link href={`/r/${code}`}>See published results</Link>
      </p>
    </main>
  );
}
