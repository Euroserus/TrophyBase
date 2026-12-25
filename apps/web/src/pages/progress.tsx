import { REASONS, sheetKey, takesPart, type Alternative, type CompState, type Doc, type Id, type Match, type Quarantined, type ScoreCell, type Sheet } from "@trophybase/core";
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { clock, formatValue, num, plural } from "../lib/format.ts";
import { useAccess, useClient, useComp, useResults, useStatus, useTask } from "../lib/hooks.ts";
import { SectionMark, sectionOf, toned } from "../icons.tsx";
import { Button, Dialog, Empty, Icon, PageHead, Problem, Select } from "../ui.tsx";

/** Things a scorer or department head should look at. Counted in the navigation. */
export function useAttention(): { conflicts: Doc[]; total: number } {
  const state = useComp();
  const access = useAccess();
  return useMemo(() => {
    const conflicts = state.conflicts.filter((d) => (access.at("scorer") ? d.entity !== "member" : ["score", "sheet", "match"].includes(d.entity) && access.runs(d.key.split("/")[0]!)));
    return { conflicts, total: conflicts.length };
  }, [state, access]);
}

const nameOf = (state: CompState, id: Id) => state.members.find((m) => m.id === id)?.name ?? "Somebody";

/** "Raft frame, team 8: Lashings tight" */
export function describeKey(state: CompState, d: { entity: string; key: string }): string {
  const [a, t, cell] = d.key.split("/");
  const activity = state.activities.find((x) => x.id === a);
  const team = state.teams.find((x) => x.id === t);
  const place = [activity ? `${activity.number}. ${activity.name}` : "", team ? `team ${team.number} ${team.name}` : ""].filter(Boolean).join(", ");
  switch (d.entity) {
    case "score": {
      const s = activity?.scoring;
      const what = s?.kind === "criteria" ? s.criteria.find((c) => c.id === cell)?.name : cell?.startsWith("a") ? `attempt ${cell.slice(1)}` : cell;
      return `${place}: ${what ?? "removed mark"}`;
    }
    case "sheet":
      return `${place}: sheet`;
    case "match":
      return `${place}: match`;
    case "comp":
      return "Competition details";
    default: {
      const lists: Record<string, { id: Id; name: string }[]> = { team: state.teams, activity: state.activities, trophy: state.trophies, section: state.sections, division: state.divisions };
      return `${d.entity[0]!.toUpperCase()}${d.entity.slice(1)}: ${lists[d.entity]?.find((x) => x.id === d.key)?.name ?? d.key}`;
    }
  }
}

export function describeData(state: CompState, d: { entity: string; key: string }, data: unknown): string {
  if (data == null) return "cleared";
  const activity = state.activities.find((x) => x.id === d.key.split("/")[0]);
  if (d.entity === "score") {
    const v = (data as ScoreCell).v;
    return v === null ? "cleared" : activity ? formatValue(activity.scoring, v) : num(v);
  }
  if (d.entity === "sheet") {
    const s = data as Sheet;
    return [s.status === "open" ? "not handed in" : s.status === "done" ? "handed in" : "verified", s.total != null ? `total ${num(s.total)}` : "", s.penalty ? `penalty ${num(s.penalty)}` : "", s.outcome ?? "", s.comment ? `“${s.comment}”` : ""].filter(Boolean).join(", ");
  }
  if (d.entity === "match") {
    const m = data as Match;
    const team = (id?: Id | null) => state.teams.find((t) => t.id === id)?.name ?? "?";
    const score = m.sa != null && m.sb != null ? ` ${num(m.sa)}–${num(m.sb)}` : "";
    return `${team(m.a)} v ${team(m.b)}${score}${m.result ? `, ${m.result === "draw" ? "draw" : `${team(m.result === "a" ? m.a : m.b)} won`}` : ""}${m.forfeit ? ", no-show" : ""}`;
  }
  const o = data as Record<string, unknown>;
  return Object.entries(o)
    .filter(([, v]) => v !== null && v !== "" && typeof v !== "object")
    .map(([k, v]) => `${k}: ${v}`)
    .join(", ");
}

export function ProgressPage() {
  const state = useComp();
  const results = useResults();
  const access = useAccess();
  const { conflicts } = useAttention();
  const [section, setSection] = useState("");
  const [recent, setRecent] = useState(false);
  const mine = state.activities.filter((a) => a.status !== "draft" && (access.seesAll || access.scope.has(a.id)));
  const sections = state.sections.filter((s) => access.seesAll || mine.some((a) => a.sectionId === s.id));
  const activities = mine.filter((a) => (!section || (a.sectionId ?? "none") === section));
  const teams = state.teams.filter((t) => t.status !== "withdrawn");
  let done = 0;
  let total = 0;
  for (const a of activities) {
    for (const r of results.activities.get(a.id)!.rows.values()) {
      total++;
      if (r.progress === "complete" || r.progress === "excused") done++;
    }
  }

  return (
    <main className="page page-wide">
      {conflicts.length ? <Conflicts conflicts={conflicts} /> : null}
      {access.at("admin") ? <Waiting /> : null}
      <PageHead
        title={total ? `${Math.floor((done / total) * 100)}% marked` : "Nothing to mark yet"}
        actions={
          <>
            {access.at("head") ? <Button icon="history" onClick={() => setRecent(true)}>Latest changes</Button> : null}
            {sections.length > 1 ? (
              <Select aria-label="Section" className="input fit" value={section} onChange={(e) => setSection(e.target.value)}>
                <option value="">Every section</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            ) : null}
          </>
        }
      >
        {total ? `${plural(total - done, "sheet", "sheets")} outstanding of ${total}` : access.at("admin") ? "Add teams and activities under Set up." : "The organisers have not added teams and activities for you yet."}
      </PageHead>
      {total ? (
        <>
          <details className="key-to-colours">
            <summary>
              <Icon name="help" /> What the colours mean
            </summary>
            <div className="legend">
              <span><i />Nothing yet</span>
              <span><i className="cell-partial" />Started</span>
              <span><i className="cell-complete" />Done</span>
              <span><i className="cell-verified" />Verified</span>
              <span><i className="cell-warning" />Mark out of range</span>
            </div>
            <div className="legend">
              {sections.map((s) => (
                <span key={s.id} className="with-mark">
                  <SectionMark section={s} small /> {s.name}
                </span>
              ))}
            </div>
          </details>
          <div className="table-wrap" style={{ maxHeight: "75dvh" }}>
            <table className="matrix">
              <thead>
                <tr>
                  <th>
                    <span className="soft">Points</span>
                  </th>
                  {teams.map((t) => (
                    <th key={t.id} title={t.name}>
                      {t.number}
                    </th>
                  ))}
                  <th>Left</th>
                </tr>
              </thead>
              <tbody>
                {activities.map((a) => {
                  const rows = results.activities.get(a.id)!.rows;
                  const left = [...rows.values()].filter((r) => r.progress === "none" || r.progress === "partial").length;
                  return (
                    <tr key={a.id} {...toned(sectionOf(state, a))}>
                      <th scope="row" title={sectionOf(state, a)?.name}>
                        <Link href={`/score/${a.id}`}>
                          <span className="ref">{a.number}.</span> <span>{a.name}</span>
                        </Link>
                      </th>
                      {teams.map((t) => {
                        const r = rows.get(t.id);
                        if (!r || !takesPart(a, t)) return <td key={t.id} className="cell-na" />;
                        const verified = state.sheets.get(sheetKey(a.id, t.id))?.status === "verified";
                        const kind = verified && r.progress === "complete" ? "verified" : r.progress;
                        const label = `${t.name}, ${a.name}: ${{ none: "nothing yet", partial: "started", complete: "done", verified: "verified", excused: "excused" }[kind]}`;
                        return (
                          <td key={t.id} className={`cell-${kind} ${r.warnings.length ? "cell-warning" : ""}`}>
                            <Link href={a.scoring.kind === "tournament" ? `/score/${a.id}` : `/score/${a.id}/${t.id}`} aria-label={label} title={[label, ...r.warnings].join("\n")}>
                              {r.progress === "none" ? "" : r.progress === "excused" ? "–" : Math.round(r.points * 10) / 10}
                            </Link>
                          </td>
                        );
                      })}
                      <td className="num">
                        {left || "✓"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <Empty icon="activities" title="No sheets yet" />
      )}
      {recent ? <Recent onClose={() => setRecent(false)} /> : null}
    </main>
  );
}

function Conflicts({ conflicts }: { conflicts: Doc[] }) {
  const state = useComp();
  const client = useClient();
  return (
    <section className="panel stack">
      <div>
        <h2>{plural(conflicts.length, "disagreement")} to settle</h2>
        <p className="soft">Two people captured different things without seeing each other's. Pick the right one; the history keeps both.</p>
      </div>
      <ul className="list">
        {conflicts.map((d) => {
          const versions: Alternative[] = [{ hlc: d.hlc, data: d.data, actor: d.actor, at: d.at }, ...d.alts!];
          return (
            <li key={`${d.entity}:${d.key}`} className="stack-s conflict">
              <strong>{describeKey(state, d)}</strong>
              <div className="row">
                {versions.map((v) => (
                  <Button key={v.hlc} title={clock(v.at)} onClick={() => void client.putAll([{ entity: d.entity, key: d.key, data: v.data, resolve: true }])}>
                    {describeData(state, d, v.data)}
                    <span className="soft small">{nameOf(state, v.actor)}</span>
                  </Button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Marks the server refused, for example because the activity was locked while a phone was offline. */
function Waiting() {
  const client = useClient();
  const state = useComp();
  const status = useStatus();
  const [held, setHeld] = useState<Quarantined[]>([]);
  const task = useTask();
  const load = () => client.call<Quarantined[]>("quarantine").then(setHeld, () => {});
  useEffect(() => {
    void load();
  }, [status.lastSync]);
  if (!held.length) return null;
  const settle = (list: Quarantined[], accept: boolean) =>
    task.run(async () => {
      for (const q of list) await client.call("quarantine", { hlc: q.event.hlc, accept });
      await load();
    });
  return (
    <section className="panel stack">
      <div className="row between">
        <div>
          <h2>{plural(held.length, "mark")} held back</h2>
          <p className="soft">The server did not take these, mostly because something was locked before they arrived.</p>
        </div>
        <div className="row">
          <Button icon="check" disabled={task.busy} onClick={() => void settle(held, true)}>
            Accept all
          </Button>
          <Button icon="close" disabled={task.busy} onClick={() => void settle(held, false)}>
            Leave all out
          </Button>
        </div>
      </div>
      <Problem>{task.error}</Problem>
      <ul className="list">
        {held.map((q) => (
          <li key={q.event.hlc} className="item item-still">
            <span className="item-main">
              <strong>
                {describeKey(state, q.event)} → {describeData(state, q.event, q.event.data)}
              </strong>
              <span>
                {nameOf(state, q.event.actor)}, {clock(q.event.at)}. {REASONS[q.reason] ?? q.reason}
              </span>
            </span>
            <Button className="btn-small" disabled={task.busy} onClick={() => void settle([q], true)}>
              Accept
            </Button>
            <Button className="btn-small" disabled={task.busy} onClick={() => void settle([q], false)}>
              Leave out
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface Entry {
  hlc: string;
  entity: string;
  key: string;
  data: unknown;
  actor: Id;
  at: number;
  device: string;
  via?: Id;
}

function Recent({ onClose }: { onClose: () => void }) {
  const client = useClient();
  const state = useComp();
  const [list, setList] = useState<Entry[] | null>(null);
  const task = useTask();
  useEffect(() => {
    void task.run(async () => setList(await client.call<Entry[]>("recent?limit=200")));
  }, []);
  return (
    <Dialog title="Latest changes" onClose={onClose} wide>
      <Problem>{task.error}</Problem>
      {list && !list.length ? <Empty title="No marks yet" /> : null}
      {list?.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
                <th>Now</th>
              </tr>
            </thead>
            <tbody>
              {list.map((e) => (
                <tr key={e.hlc}>
                  <td className="nowrap small">{clock(e.at)}</td>
                  <td className="small">
                    {nameOf(state, e.actor)}
                    {e.via ? <span className="soft"> via {nameOf(state, e.via)}</span> : null}
                    <div className="soft">{e.device}</div>
                  </td>
                  <td>{describeKey(state, e)}</td>
                  <td>{describeData(state, e, e.data)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Dialog>
  );
}
