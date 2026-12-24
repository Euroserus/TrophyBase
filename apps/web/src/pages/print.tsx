import { cellsFor, criterionPoints, formatPoints, sheetKey, takesPart, type Activity, type CompState, type Results, type WithId } from "@trophybase/core";
import { Fragment, useState, type ReactNode } from "react";
import { Link, Route, Switch } from "wouter";
import { dateRange, num, ordinal, plural } from "../lib/format.ts";
import { useAccess, useComp, useResults } from "../lib/hooks.ts";
import { Button, Check, Empty, PageHead, Select } from "../ui.tsx";
import { sourceName } from "./results.tsx";

const DOCUMENTS = [
  ["judge-sheets", "Judge mark sheets", "One page for each activity, with a column for every team. For marking on paper."],
  ["standings", "Trophy standings", "Every team's place and total for each trophy."],
  ["winners", "Winners", "The top places for every trophy on one page, for the closing parade."],
  ["team-sheets", "Team score sheets", "One page for each team with all its marks, places and comments, to hand out afterwards."],
  ["outstanding", "Outstanding sheets", "What still has to be marked, by activity."],
] as const;

/** To save any of these as a PDF, choose "Save as PDF" as the printer. */
export function PrintPage() {
  return (
    <Switch>
      <Route path="/print/:what">{(p) => <Preview what={p.what} />}</Route>
      <Route>
        <main className="page">
          <PageHead title="Print or save as PDF" />
          <ul className="list">
            {DOCUMENTS.map(([id, name, what]) => (
              <li key={id}>
                <Link className="item" href={`/print/${id}`}>
                  <span className="item-main">
                    <strong>{name}</strong>
                    <span>{what}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="soft">Spreadsheets of the same tables are on the Results page under Export.</p>
        </main>
      </Route>
    </Switch>
  );
}

function Preview({ what }: { what: string }) {
  const state = useComp();
  const results = useResults();
  const access = useAccess();
  const [filter, setFilter] = useState("");
  const [places, setPlaces] = useState(true);
  const [detail, setDetail] = useState(false);
  const doc = DOCUMENTS.find((d) => d[0] === what);
  if (!doc) return null;
  const activities = state.activities.filter((a) => a.status !== "draft");
  const teams = state.teams.filter((t) => t.status !== "withdrawn");
  let pages: ReactNode[] = [];
  let options: [string, string][] = [];
  if (what === "judge-sheets") {
    options = [...state.sections.map((s): [string, string] => [`s:${s.id}`, `All of ${s.name}`]), ...activities.map((a): [string, string] => [a.id, `${a.number}. ${a.name}`])];
    pages = activities.filter((a) => !filter || a.id === filter || `s:${a.sectionId}` === filter).map((a) => <JudgeSheet key={a.id} state={state} activity={a} />);
  } else if (what === "standings") {
    options = state.trophies.map((t) => [t.id, t.name]);
    pages = results.trophies.filter((t) => !filter || t.trophy.id === filter).map((t) => <Standings key={t.trophy.id} state={state} t={t} />);
  } else if (what === "winners") {
    pages = [<Winners key="w" state={state} results={results} />];
  } else if (what === "team-sheets") {
    options = teams.map((t) => [t.id, `${t.number}. ${t.name}`]);
    pages = teams.filter((t) => !filter || t.id === filter).map((t) => <TeamSheet key={t.id} state={state} results={results} teamId={t.id} places={places} detail={detail} />);
  } else {
    pages = [<Outstanding key="o" state={state} results={results} />];
  }
  return (
    <>
      <div className="page no-print" style={{ paddingBottom: "var(--s4)" }}>
        <PageHead
          back={
            <Link className="crumb" href="/print">
              ← Everything you can print
            </Link>
          }
          title={doc[1]}
          actions={
            <>
              {options.length ? (
                <Select aria-label="Which pages" className="input fit" value={filter} onChange={(e) => setFilter(e.target.value)}>
                  <option value="">All</option>
                  {options.map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </Select>
              ) : null}
              <Button kind="main" disabled={!pages.length} onClick={() => window.print()}>
                Print {plural(pages.length, "page")}
              </Button>
            </>
          }
        />
        {what === "team-sheets" && access.at("scorer") ? (
          <div className="row" style={{ gap: "1.25rem" }}>
            <Check label="Show places" checked={places} onChange={setPlaces} />
            <Check label="Show every criterion" checked={detail} onChange={setDetail} />
          </div>
        ) : null}
        {!pages.length ? <Empty title="Nothing to print yet" /> : null}
      </div>
      <div className="paper">{pages}</div>
    </>
  );
}

function Page({ state, title, children }: { state: CompState; title: string; children: ReactNode }) {
  const { name, startDate, endDate, footnote } = state.settings;
  return (
    <section className="sheet-page stack">
      <div className="row between" style={{ alignItems: "baseline" }}>
        <h1>{title}</h1>
        <span>{[name, dateRange(startDate, endDate)].filter(Boolean).join(", ")}</span>
      </div>
      {children}
      {footnote ? <p className="small">{footnote}</p> : null}
    </section>
  );
}

/** More columns than this do not fit on a page, so the table starts again below. */
const ACROSS = 20;

function JudgeSheet({ state, activity: a }: { state: CompState; activity: WithId<Activity> }) {
  const teams = state.teams.filter((t) => t.status !== "withdrawn" && takesPart(a, t));
  const s = a.scoring;
  const rows =
    s.kind === "criteria"
      ? s.criteria.map((c) => ({ name: c.name, note: c.kind === "deduct" ? "faults" : c.kind === "check" ? "✓ / ✗" : "", max: num(c.max) }))
      : s.kind === "tournament"
        ? []
        : cellsFor(s).map((_, i) => ({ name: s.kind === "placing" ? "Place" : s.attempts > 1 ? `Attempt ${i + 1}` : "Result", note: s.kind === "measure" ? (s.unit === "time" ? "min:sec" : (s.unitLabel ?? "")) : "", max: "" }));
  const chunks = Array.from({ length: Math.ceil(teams.length / ACROSS) }, (_, i) => teams.slice(i * ACROSS, (i + 1) * ACROSS));
  const matches = state.matches.get(a.id) ?? [];
  const team = (id?: string | null) => {
    const t = state.teams.find((x) => x.id === id);
    return t ? `${t.number}. ${t.name}` : "";
  };
  return (
    <Page state={state} title={`${a.number}. ${a.name}`}>
      <div className="row between small">
        <span>{[a.opens && `${a.opens}${a.closes ? ` to ${a.closes}` : ""}`, a.location].filter(Boolean).join(", ")}</span>
        <span>Judge: ______________________________</span>
      </div>
      {a.instructions ? <p className="pre small">{a.instructions}</p> : null}
      {s.kind === "tournament" ? (
        <table>
          <thead>
            <tr>
              <th>Pool</th>
              <th>Team</th>
              <th>Score</th>
              <th>Score</th>
              <th>Team</th>
            </tr>
          </thead>
          <tbody className="blank">
            {matches.map((m) => (
              <tr key={m.id}>
                <td>{m.stage === "pool" ? m.pool : "Knockout"}</td>
                <td>{team(m.a)}</td>
                <td>{m.sa}</td>
                <td>{m.sb}</td>
                <td>{team(m.b)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {rows.length
        ? chunks.map((chunk, i) => (
            <table key={i} style={{ breakInside: "avoid" }}>
              <thead>
                <tr>
                  <th>Team number</th>
                  <th className="num">Marks</th>
                  {chunk.map((t) => (
                    <th key={t.id} style={{ textAlign: "center" }}>
                      {t.number}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="blank">
                {rows.map((r, j) => (
                  <tr key={j}>
                    <td>
                      {r.name} {r.note ? <small>({r.note})</small> : null}
                    </td>
                    <td className="num">{r.max}</td>
                    {chunk.map((t) => (
                      <td key={t.id} />
                    ))}
                  </tr>
                ))}
                {s.kind === "criteria" ? (
                  <tr>
                    <td>
                      <strong>Total</strong>
                    </td>
                    <td className="num">
                      <strong>{num(s.criteria.reduce((n, c) => n + c.max, 0))}</strong>
                    </td>
                    {chunk.map((t) => (
                      <td key={t.id} />
                    ))}
                  </tr>
                ) : null}
              </tbody>
            </table>
          ))
        : null}
    </Page>
  );
}

function Standings({ state, t }: { state: CompState; t: Results["trophies"][number] }) {
  const d = state.settings.decimals;
  const parts = t.trophy.sources.length > 1 ? t.trophy.sources : [];
  const missing = t.rows.reduce((n, r) => n + r.missing.length, 0);
  return (
    <Page state={state} title={t.trophy.name}>
      <p>
        {[t.trophy.description, state.divisions.find((x) => x.id === t.trophy.divisionId)?.name, `out of ${num(t.max)}`].filter(Boolean).join(", ")}
        {missing ? ` · Provisional: ${plural(missing, "sheet")} outstanding` : ""}
      </p>
      <table>
        <thead>
          <tr>
            <th>Place</th>
            <th>No.</th>
            <th>Team</th>
            {parts.map((s, i) => (
              <th key={i} className="num">
                {sourceName(state, s)}
              </th>
            ))}
            <th className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {t.rows.map((r) => {
            const team = state.teams.find((x) => x.id === r.teamId)!;
            return (
              <tr key={r.teamId}>
                <td>{r.place}</td>
                <td>{team.number}</td>
                <td>{team.name}</td>
                {parts.length ? r.parts.map((p, i) => <td key={i} className="num">{formatPoints(p.points, d)}</td>) : null}
                <td className="num">
                  <strong>{formatPoints(r.total, d)}</strong>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Page>
  );
}

function Winners({ state, results }: { state: CompState; results: Results }) {
  return (
    <Page state={state} title="Winners">
      <table>
        <tbody>
          {results.trophies.map((t) => (
            <Fragment key={t.trophy.id}>
              <tr>
                <th colSpan={4}>
                  {t.trophy.name}
                  {t.trophy.description ? `, ${t.trophy.description}` : ""}
                </th>
              </tr>
              {t.rows
                .filter((r) => r.place <= t.trophy.places && r.total > 0)
                .map((r) => {
                  const team = state.teams.find((x) => x.id === r.teamId)!;
                  return (
                    <tr key={r.teamId}>
                      <td>{ordinal(r.place)}</td>
                      <td>{team.number}</td>
                      <td>{team.name}</td>
                      <td className="num">{formatPoints(r.total, state.settings.decimals)}</td>
                    </tr>
                  );
                })}
            </Fragment>
          ))}
        </tbody>
      </table>
    </Page>
  );
}

function TeamSheet({ state, results, teamId, places, detail }: { state: CompState; results: Results; teamId: string; places: boolean; detail: boolean }) {
  const team = state.teams.find((t) => t.id === teamId)!;
  const trophies = results.trophies.flatMap((t) => {
    const r = t.rows.find((x) => x.teamId === teamId);
    return r ? [{ t, r }] : [];
  });
  const rows = state.activities.flatMap((a) => {
    const res = results.activities.get(a.id)!;
    const r = res.rows.get(teamId);
    return a.status !== "draft" && r ? [{ a, r, worth: res.worth, comment: state.sheets.get(sheetKey(a.id, teamId))?.comment }] : [];
  });
  return (
    <Page state={state} title={`${team.number}. ${team.name}`}>
      <table className="compact">
        <thead>
          <tr>
            <th>Trophy</th>
            <th className="num">Score</th>
            <th className="num">Out of</th>
            {places ? <th className="num">Place</th> : null}
          </tr>
        </thead>
        <tbody>
          {trophies.map(({ t, r }) => (
            <tr key={t.trophy.id}>
              <td>{t.trophy.name}</td>
              <td className="num">{formatPoints(r.total, state.settings.decimals)}</td>
              <td className="num">{num(t.max)}</td>
              {places ? (
                <td className="num">
                  {r.total > 0 || !r.missing.length ? `${ordinal(r.place)} of ${t.rows.length}` : "–"}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
      <table className="compact">
        <thead>
          <tr>
            <th>No.</th>
            <th>Activity</th>
            <th className="num">Score</th>
            <th className="num">Out of</th>
            <th>Comment</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ a, r, worth, comment }) => (
            <Fragment key={a.id}>
            <tr>
              <td>{a.number}</td>
              <td>{a.name}</td>
              <td className="num">{r.progress === "none" ? "–" : r.progress === "excused" ? "Excused" : num(r.points)}</td>
              <td className="num">{num(worth)}</td>
              <td>{comment}</td>
            </tr>
            {detail ? marksFor(state, a, teamId).map((m) => (
              <tr key={m.name} className="detail">
                <td />
                <td>{m.name}</td>
                <td className="num">{m.points}</td>
                <td className="num">{m.max}</td>
                <td />
              </tr>
            )) : null}
            </Fragment>
          ))}
        </tbody>
      </table>
    </Page>
  );
}

/** Separate marks, when they were captured and not just a total. */
function marksFor(state: CompState, a: WithId<Activity>, teamId: string): { name: string; points: string; max: string }[] {
  const key = sheetKey(a.id, teamId);
  const cells = state.scores.get(key);
  if (a.scoring.kind !== "criteria" || !cells || state.sheets.get(key)?.total != null) return [];
  return a.scoring.criteria.map((c) => {
    const given = [...(cells.get(c.id)?.values() ?? [])];
    const points = given.reduce((n, v) => n + criterionPoints(c, v), 0) / (given.length || 1);
    return { name: c.name, points: given.length ? num(points) : "–", max: num(c.max) };
  });
}

function Outstanding({ state, results }: { state: CompState; results: Results }) {
  const list = state.activities.flatMap((a) => {
    if (a.status === "draft") return [];
    const missing = [...results.activities.get(a.id)!.rows.values()].filter((r) => r.progress === "none" || r.progress === "partial").map((r) => state.teams.find((t) => t.id === r.teamId)!.number);
    return missing.length ? [{ a, missing }] : [];
  });
  return (
    <Page state={state} title="Outstanding sheets">
      {!list.length ? <p>Everything is marked.</p> : null}
      <table>
        <tbody>
          {list.map(({ a, missing }) => (
            <tr key={a.id}>
              <td>{a.number}</td>
              <td>{a.name}</td>
              <td>{missing.length === results.activities.get(a.id)!.rows.size ? "All teams" : `Teams ${missing.join(", ")}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Page>
  );
}
