import { formatPoints, publishResults, randomId, type CompState, type Id, type Results, type TrophyResult, type TrophySource, type WithId, type Penalty } from "@trophybase/core";
import { useState } from "react";
import { Link, Redirect, useLocation } from "wouter";
import { clock, csv, download, fileStamp, num, plural } from "../lib/format.ts";
import { useAccess, useClient, useComp, useResults, useTask } from "../lib/hooks.ts";
import { SectionMark, sectionOf, toned, TrophyMark } from "../icons.tsx";
import { Button, Check, Dialog, Empty, Field, Icon, Input, Menu, Notice, NumberInput, PageHead, Problem, Select, TeamNumber } from "../ui.tsx";

export const sourceName = (state: CompState, s: TrophySource) =>
  s.type === "all" ? "Everything" : s.type === "section" ? (state.sections.find((x) => x.id === s.id)?.name ?? "Removed section") : (state.activities.find((x) => x.id === s.id)?.name ?? "Removed activity");

/** The section behind a part of a trophy, for its colour. */
export const sourceSection = (state: CompState, s: TrophySource) => {
  const id = s.type === "section" ? s.id : s.type === "activity" ? state.activities.find((a) => a.id === s.id)?.sectionId : null;
  return state.sections.find((x) => x.id === id);
};

export function ResultsPage({ open }: { open?: string }) {
  const state = useComp();
  const results = useResults();
  const access = useAccess();
  const [, go] = useLocation();
  const [dialog, setDialog] = useState<"publish" | "penalties" | null>(null);
  const [detail, setDetail] = useState<Id | null>(null);
  if (!results.trophies.length) {
    return (
      <main className="page">
        <Empty icon="trophy" title="No trophies yet">Add trophies under Set up to see standings.</Empty>
      </main>
    );
  }
  const current = results.trophies.find((t) => t.trophy.id === open);
  if (!current) return <Redirect to={`/results/${results.trophies[0]!.trophy.id}`} replace />;
  const { trophy } = current;
  const { decimals } = state.settings;
  const missing = current.rows.reduce((n, r) => n + r.missing.length, 0);
  const parts = trophy.sources.length > 1 || trophy.mode === "weighted" ? trophy.sources : [];
  const row = current.rows.find((r) => r.teamId === detail);

  return (
    <main className="page">
      <PageHead
        title={
          <span className="with-mark">
            <TrophyMark state={state} trophy={trophy} /> {trophy.name}
          </span>
        }
        actions={
          <>
            {access.at("admin") ? (
              <>
                <Link className="btn" href="/stage">
                  <Icon name="present" />
                  Prize-giving
                </Link>
                {/* Not the thing to press while sheets are still out. */}
                <Button kind={missing ? "plain" : "main"} icon={state.published ? "good" : "publish"} onClick={() => setDialog("publish")}>
                  {state.published ? "Published" : "Publish"}
                </Button>
              </>
            ) : null}
            <Menu>
              {access.at("scorer") ? (
                <Button icon="penalty" onClick={() => setDialog("penalties")}>
                  Penalties{state.penalties.length ? ` (${state.penalties.length})` : ""}
                </Button>
              ) : null}
              <Button icon="download" onClick={() => download(`${trophy.name} ${fileStamp()}.csv`, trophyCsv(state, current), "text/csv")}>
                Export table
              </Button>
              {access.at("scorer") ? (
                <Button icon="download" onClick={() => download(`${state.settings.name} all marks ${fileStamp()}.csv`, marksCsv(state, results), "text/csv")}>
                  Export all marks
                </Button>
              ) : null}
            </Menu>
          </>
        }
      >
        {[trophy.description, trophy.divisionId ? state.divisions.find((d) => d.id === trophy.divisionId)?.name : "", trophy.mode === "weighted" ? "weighted percentages" : `out of ${num(current.max)}`].filter(Boolean).join(" · ")}
      </PageHead>
      {missing ? (
        <Notice kind="warn" action={<Link className="btn btn-small" href="/progress">See what is missing</Link>}>
          Not final: {plural(missing, "sheet is", "sheets are")} still outstanding for this trophy.
        </Notice>
      ) : current.rows.length ? (
        <Notice kind="good">Every sheet for this trophy is in.</Notice>
      ) : null}
      {state.conflicts.some((c) => c.entity === "score" || c.entity === "sheet" || c.entity === "match") ? <Notice kind="warn">Some marks are in dispute. Settle them on the Progress page before announcing anything.</Notice> : null}
      {results.trophies.length > 1 ? (
        <div>
          <Select aria-label="Trophy" className="input fit" value={trophy.id} onChange={(e) => go(`/results/${e.target.value}`)}>
            {results.trophies.map((t) => (
              <option key={t.trophy.id} value={t.trophy.id}>
                {t.trophy.name}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Place</th>
              <th>Team</th>
              {parts.map((s, i) => (
                <th key={i} className="num hide-small" {...toned(sourceSection(state, s))}>
                  <span className={sourceSection(state, s) ? "tone-text" : ""}>{sourceName(state, s)}</span>
                  {trophy.mode === "weighted" ? <div>/ {num(s.weight ?? 0)}</div> : null}
                </th>
              ))}
              {trophy.penalties && state.penalties.length ? <th className="num hide-small">Penalties</th> : null}
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {current.rows.map((r) => {
              const team = state.teams.find((t) => t.id === r.teamId)!;
              return (
                <tr key={r.teamId} className={r.place <= trophy.places && r.total > 0 ? "podium" : ""}>
                  <td className="place">
                    {r.place}
                    {r.place <= Math.min(3, trophy.places) && r.total > 0 ? <span className={`medal medal-${r.place}`}><Icon name="placing" /></span> : null}
                  </td>
                  <td>
                    <div className="standing">
                      <button type="button" className="link team" onClick={() => setDetail(r.teamId)}>
                        <TeamNumber n={team.number} />
                        <span>{team.name}</span>
                      </button>
                      {r.tied ? <span className="small soft">Tied </span> : null}
                      {r.tieBroken ? <span className="small soft">Placed on tie-breaker </span> : null}
                      {r.missing.length ? <span className="small soft">{r.missing.length} outstanding</span> : null}
                    </div>
                  </td>
                  {r.parts.length === parts.length
                    ? r.parts.map((p, i) => (
                        <td key={i} className="num hide-small">
                          {formatPoints(p.points, Math.max(decimals, p.points % 1 ? 1 : 0))}
                        </td>
                      ))
                    : null}
                  {trophy.penalties && state.penalties.length ? <td className="num hide-small">{r.penalties ? `−${num(r.penalties)}` : ""}</td> : null}
                  <td className="num total-cell">{formatPoints(r.total, decimals)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {row ? <TeamDialog state={state} results={results} teamId={row.teamId} trophy={current} onClose={() => setDetail(null)} /> : null}
      {dialog === "publish" ? <PublishDialog results={results} onClose={() => setDialog(null)} /> : null}
      {dialog === "penalties" ? <PenaltiesDialog onClose={() => setDialog(null)} /> : null}
    </main>
  );
}

function TeamDialog({ state, results, teamId, trophy, onClose }: { state: CompState; results: Results; teamId: Id; trophy: TrophyResult; onClose: () => void }) {
  const team = state.teams.find((t) => t.id === teamId)!;
  const ids = new Set(trophy.activityIds);
  return (
    <Dialog title={`${team.number}. ${team.name}`} onClose={onClose}>
      <p className="soft">What counts towards the {trophy.trophy.name}.</p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Activity</th>
              <th className="num">Points</th>
              <th className="num">Out of</th>
            </tr>
          </thead>
          <tbody>
            {state.activities
              .filter((a) => ids.has(a.id))
              .map((a) => {
                const res = results.activities.get(a.id)!;
                const r = res.rows.get(teamId);
                return r ? (
                  <tr key={a.id}>
                    <td>
                      <SectionMark section={sectionOf(state, a)} small />{" "}
                      <Link href={a.scoring.kind === "tournament" ? `/score/${a.id}` : `/score/${a.id}/${teamId}`}>
                        {a.number}. {a.name}
                      </Link>
                    </td>
                    <td className="num">{r.progress === "none" ? "–" : num(r.points)}</td>
                    <td className="num">{num(res.worth)}</td>
                  </tr>
                ) : null;
              })}
          </tbody>
        </table>
      </div>
    </Dialog>
  );
}

function PublishDialog({ results, onClose }: { results: Results; onClose: () => void }) {
  const state = useComp();
  const client = useClient();
  const names = new Set(state.published?.trophies.map((t) => t.name));
  const [chosen, setChosen] = useState<Set<Id>>(() => new Set(results.trophies.filter((t) => !state.published || names.has(t.trophy.name)).map((t) => t.trophy.id)));
  const [copied, setCopied] = useState(false);
  const task = useTask();
  const link = `${location.origin}/r/${client.session.code}`;
  const outstanding = results.trophies.filter((t) => chosen.has(t.trophy.id) && t.rows.some((r) => r.missing.length)).length;
  return (
    <Dialog
      title="Publish results"
      onClose={onClose}
      actions={
        <>
          {state.published ? (
            <Button kind="danger" disabled={task.busy} onClick={() => void task.run(() => client.put("published", "results", null)).then((ok) => ok && onClose())}>
              Take down
            </Button>
          ) : null}
          <Button kind="main" icon="publish" disabled={task.busy || !chosen.size} onClick={() => void task.run(() => client.put("published", "results", publishResults(state, results, chosen, Date.now())))}>
            {state.published ? "Publish again with the latest marks" : "Publish"}
          </Button>
        </>
      }
    >
      <p>Anyone with the link can see the standings you choose, as they are right now. Later changes stay private until you publish again.</p>
      <div className="stack-s">
        {results.trophies.map((t) => (
          <Check
            key={t.trophy.id}
            label={t.trophy.name}
            checked={chosen.has(t.trophy.id)}
            onChange={(on) => {
              const next = new Set(chosen);
              if (on) next.add(t.trophy.id);
              else next.delete(t.trophy.id);
              setChosen(next);
            }}
          />
        ))}
      </div>
      {outstanding ? <Notice kind="warn">{plural(outstanding, "trophy", "trophies")} still {outstanding === 1 ? "has" : "have"} sheets outstanding.</Notice> : null}
      {state.published ? (
        <Notice
          kind="good"
          action={
            <Button icon="copy" className="btn-small" onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true))}>
              {copied ? "Copied" : "Copy link"}
            </Button>
          }
        >
          Published {clock(state.published.at)} at <a href={link}>{link}</a>
        </Notice>
      ) : null}
      <Problem>{task.error}</Problem>
    </Dialog>
  );
}

function PenaltiesDialog({ onClose }: { onClose: () => void }) {
  const state = useComp();
  const client = useClient();
  const blank = { teamId: "", points: null as number | null, reason: "" };
  const [form, setForm] = useState(blank);
  const task = useTask();
  const add = () => {
    const data: Penalty = { teamId: form.teamId, points: form.points!, reason: form.reason.trim() };
    return task.run(() => client.put("penalty", randomId(), data)).then((ok) => ok && setForm(blank));
  };
  return (
    <Dialog title="Penalties" onClose={onClose}>
      <p className="soft">For breaking competition rules. They come off every trophy that counts penalties. Marks lost in a single activity belong on that sheet instead.</p>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <div className="cols">
          <Field label="Team">
            <Select required value={form.teamId} onChange={(e) => setForm({ ...form, teamId: e.target.value })}>
              <option value="">Choose…</option>
              {state.teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.number}. {t.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Points to take off">
            <NumberInput value={form.points} onChange={(points) => setForm({ ...form, points })} />
          </Field>
        </div>
        <Field label="Reason">
          <Input required value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
        </Field>
        <Problem>{task.error}</Problem>
        <div>
          <Button kind="main" icon="plus" type="submit" disabled={task.busy || !form.teamId || !form.points || form.points < 0 || !form.reason.trim()}>
            Add penalty
          </Button>
        </div>
      </form>
      {state.penalties.length ? (
        <ul className="list">
          {state.penalties.map((p: WithId<Penalty>) => {
            const t = state.teams.find((x) => x.id === p.teamId);
            return (
              <li key={p.id} className="item item-still">
                <TeamNumber n={t?.number ?? "?"} />
                <span className="item-main">
                  <strong>
                    −{num(p.points)} {t?.name}
                  </strong>
                  <span>{p.reason}</span>
                </span>
                <Button className="btn-small" onClick={() => void client.put("penalty", p.id, null).catch(() => {})}>
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Dialog>
  );
}

function trophyCsv(state: CompState, t: TrophyResult): string {
  const many = t.trophy.sources.length > 1 ? t.trophy.sources : [];
  return csv([
    ["Place", "Team number", "Team", ...many.map((s) => sourceName(state, s)), "Penalties", "Total", "Out of"],
    ...t.rows.map((r) => {
      const team = state.teams.find((x) => x.id === r.teamId)!;
      return [r.place, team.number, team.name, ...(many.length ? r.parts.map((p) => p.points) : []), r.penalties, r.total, t.max];
    }),
  ]);
}

/** One line per team, one column per activity: the shape everybody expects in a spreadsheet. */
function marksCsv(state: CompState, results: Results): string {
  const activities = state.activities.filter((a) => a.status !== "draft");
  const division = new Map(state.divisions.map((d) => [d.id, d.name]));
  return csv([
    ["Team number", "Team", "Division", ...activities.map((a) => `${a.number}. ${a.name}`)],
    ["", "", "Out of", ...activities.map((a) => results.activities.get(a.id)!.worth)],
    ...state.teams.map((t) => [
      t.number,
      t.name,
      division.get(t.divisionId ?? "") ?? "",
      ...activities.map((a) => {
        const r = results.activities.get(a.id)!.rows.get(t.id);
        return !r || r.progress === "none" ? "" : r.progress === "excused" ? "excused" : r.points;
      }),
    ]),
  ]);
}
