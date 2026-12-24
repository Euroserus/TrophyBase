import { REASONS, SYNC_PUSH_LIMIT, type Session, type SyncResponse } from "@trophybase/core";
import { useEffect, useRef, useState } from "react";
import { api, ApiError, messageOf } from "../lib/api.ts";
import { plural } from "../lib/format.ts";
import { unpack, type Handover } from "../lib/handover.ts";
import { useTask } from "../lib/hooks.ts";
import { Button, Field, Input, Notice, Problem } from "../ui.tsx";

type Step = { at: "reading" } | { at: "sending" } | { at: "sign-in" } | { at: "done"; accepted: number; refused: string[] } | { at: "failed"; message: string };

/** Opened on the scoring PC's address by a phone that brings marks in its link. */
export function HandoverPage() {
  const [step, setStep] = useState<Step>({ at: "reading" });
  const [password, setPassword] = useState("");
  const parcel = useRef<Handover | null>(null);
  const started = useRef(false);
  const task = useTask();

  const send = async (token: string) => {
    const h = parcel.current!;
    setStep({ at: "sending" });
    let accepted = 0;
    const refused: string[] = [];
    try {
      for (let i = 0; i < h.events.length; i += SYNC_PUSH_LIMIT) {
        const r = await api<SyncResponse>(`/api/c/${h.compId}/sync`, { token, body: { cursor: "", events: h.events.slice(i, i + SYNC_PUSH_LIMIT) } });
        accepted += r.acked.length;
        refused.push(...r.rejected.map((x) => x.reason));
      }
      setStep({ at: "done", accepted, refused });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setStep({ at: "sign-in" });
      else setStep({ at: "failed", message: e instanceof ApiError && e.status === 404 ? "This PC does not have your competition." : messageOf(e) });
    }
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    unpack(location.hash.slice(1)).then(
      (h) => {
        parcel.current = h;
        void send(h.token);
      },
      () => setStep({ at: "failed", message: "The link was cut short. Try again, or save your marks to a file instead." }),
    );
  }, []);

  const h = parcel.current;
  return (
    <main className="page page-narrow">
      <h1>{h?.name ?? "Handing over marks"}</h1>
      {step.at === "reading" || step.at === "sending" ? <Notice>Saving your marks on the scoring PC…</Notice> : null}
      {step.at === "failed" ? (
        <Notice kind="bad" action={h ? <Button onClick={() => void send(h.token)}>Try again</Button> : null}>
          {step.message} Your marks are still on your phone.
        </Notice>
      ) : null}
      {step.at === "sign-in" ? (
        <form
          className="panel stack"
          onSubmit={(e) => {
            e.preventDefault();
            void task.run(async () => {
              const s = await api<Session>("/api/login", { body: { code: h!.code, username: h!.username, password } });
              await send(s.token);
            });
          }}
        >
          <p>This PC has not heard of your sign-in yet. Enter your password to hand over {plural(h!.events.length, "mark")}.</p>
          <Field label={`Password for ${h!.username}`}>
            <Input type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Problem>{task.error}</Problem>
          <Button kind="main" big type="submit" disabled={task.busy || !password}>
            Hand over
          </Button>
        </form>
      ) : null}
      {step.at === "done" ? (
        <>
          <Notice kind="good">
            <strong>{plural(step.accepted, "mark is", "marks are")} saved on the scoring PC.</strong> Go back to TrophyBase on your phone and carry on.
          </Notice>
          {step.refused.length ? (
            <Notice kind="warn">
              {plural(step.refused.length, "mark was", "marks were")} not accepted: {[...new Set(step.refused)].map((r) => REASONS[r] ?? r).join(" ")} An admin can still let them in from the Progress page.
            </Notice>
          ) : null}
          <p className="soft">Your phone will still show them as unsent until it reaches the internet. That is fine: nothing is counted twice.</p>
        </>
      ) : null}
    </main>
  );
}
