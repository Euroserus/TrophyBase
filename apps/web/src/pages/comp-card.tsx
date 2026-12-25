import { isScoped, judgeActivities, ROLE_LABELS, scoreActivity, type Section, type WithId } from "@trophybase/core";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { ROLE_ICONS, SectionMark } from "../icons.tsx";
import { CompClient } from "../lib/client.ts";
import { forgetSession, unsentCount, type SavedSession } from "../lib/db.ts";
import { ago, dateRange, plural } from "../lib/format.ts";
import { useTask } from "../lib/hooks.ts";
import { Confirm, Icon, IconButton, Notice } from "../ui.tsx";

interface Overview {
  when: string;
  size: string;
  sections: WithId<Section>[];
  /** Sheets this person looks after: all of them, or only those of their own activities. */
  done: number;
  total: number;
  unsent: number;
}

/** From what is stored on this device, so it is there without a signal too. */
async function look(session: SavedSession): Promise<Overview> {
  const { state, unsent } = await CompClient.peek(session);
  const scope = judgeActivities(session.me, state.activities);
  const activities = state.activities.filter((a) => a.status !== "draft" && scope.has(a.id));
  let done = 0;
  let total = 0;
  for (const a of activities) {
    for (const r of scoreActivity(state, a).rows.values()) {
      total++;
      if (r.progress === "complete" || r.progress === "excused") done++;
    }
  }
  const { venue, startDate, endDate } = state.settings;
  return {
    when: [dateRange(startDate, endDate), venue].filter(Boolean).join(" · "),
    size: `${plural(activities.length, "activity", "activities")}, ${plural(state.teams.length, "team")}`,
    sections: state.sections.filter((s) => activities.some((a) => a.sectionId === s.id)),
    done,
    total,
    unsent,
  };
}

/** A competition on this device, and how far it is. */
export function CompCard({ session: s, onGone }: { session: SavedSession; onGone: () => void }) {
  const [asking, setAsking] = useState<number | null>(null);
  const [now, setNow] = useState<Overview | null>(null);
  const task = useTask();
  useEffect(() => {
    let gone = false;
    // Without it the card still opens the competition.
    look(s).then((o) => gone || setNow(o), () => {});
    return () => void (gone = true);
  }, [s.sid]);
  const share = now?.total ? Math.floor((now.done / now.total) * 100) : 0;
  return (
    <li className="comp">
      <Link className="comp-open" href={`/c/${encodeURIComponent(s.sid)}/`}>
        <span className="comp-name">
          <strong>{s.name}</strong>
          {now?.when ? <span className="soft">{now.when}</span> : null}
        </span>
        {now?.total ? (
          <span className="comp-done">
            <span>
              <strong>{share}%</strong> {isScoped(s.me.role) ? "of your sheets marked" : "marked"}
            </span>
            <i style={{ "--done": `${share}%` } as object} />
          </span>
        ) : null}
        {now?.sections.length ? (
          <span className="comp-facts">
            {now.sections.map((x) => (
              <SectionMark key={x.id} section={x} small />
            ))}
            <span className="small soft">{now.size}</span>
          </span>
        ) : null}
        <span className="comp-who small soft">
          <Icon name={ROLE_ICONS[s.me.role]} />
          <span>
            {s.me.name}, {ROLE_LABELS[s.me.role].name.toLowerCase()} · {s.code} · opened {ago(s.lastUsed)}
          </span>
        </span>
        {now?.unsent ? (
          <span className="tag tag-warn">
            <Icon name="sending" /> {plural(now.unsent, "mark")} not sent yet
          </span>
        ) : null}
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
