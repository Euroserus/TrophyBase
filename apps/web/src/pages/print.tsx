import { cellsFor, criterionPoints, formatPoints, judgeActivities, sheetKey, takesPart, type Activity, type CompState, type Results, type WithId } from "@trophybase/core";
import { Fragment, useState, type ReactNode } from "react";
import { Link, Route, Switch } from "wouter";
import { num, plural } from "../lib/format.ts";
import { useAccess, useComp, useResults } from "../lib/hooks.ts";
import { Button, Check, Empty, Icon, PageHead, Select } from "../ui.tsx";

const DOCUMENTS = [
  ["judge-sheets", "Judge mark sheets", "score", "One page for each activity, with a column for every team. For marking on paper."],
  ["itinerary", "Test itinerary", "time", "Every activity with its time and judges, on one list."],
  ["standings", "Trophy standings", "award", "Every team's place and total for each trophy."],
  ["winners", "Winners", "trophy", "The top places for every trophy on one page, for the closing parade."],
  ["team-sheets", "Team score sheets", "teams", "One page for each team with all its marks and places, to hand out afterwards. Comments can be added."],
  ["outstanding", "Outstanding sheets", "progress", "What still has to be marked, by activity."],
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
            {DOCUMENTS.map(([id, name, icon, what]) => (
              <li key={id}>
                <Link className="item" href={`/print/${id}`}>
                  <span className="mark">
                    <Icon name={icon} />
                  </span>
                  <span className="item-main">
                    <strong>{name}</strong>
                    <span>{what}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="soft">Spreadsheets of the same tables are on the Results page under More.</p>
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
  const [comments, setComments] = useState(false);
  const doc = DOCUMENTS.find((d) => d[0] === what);
  if (!doc) return null;
  const activities = state.activities.filter((a) => a.status !== "draft");
  const teams = state.teams.filter((t) => t.status !== "withdrawn");
  let pages: ReactNode[] = [];
  let options: [string, string][] = [];
  if (what === "judge-sheets") {
    options = [...state.sections.map((s): [string, string] => [`s:${s.id}`, `All of ${s.name}`]), ...activities.map((a): [string, string] => [a.id, `${a.number}. ${a.name}`])];
    pages = activities.filter((a) => !filter || a.id === filter || `s:${a.sectionId}` === filter).map((a) => <JudgeSheet key={a.id} state={state} activity={a} />);
  } else if (what === "itinerary") {
    pages = activities.length ? [<Itinerary key="i" state={state} activities={activities} />] : [];
  } else if (what === "standings") {
    options = state.trophies.map((t) => [t.id, t.name]);
    pages = results.trophies.filter((t) => !filter || t.trophy.id === filter).map((t) => <Standings key={t.trophy.id} state={state} t={t} />);
  } else if (what === "winners") {
    pages = [<Winners key="w" state={state} results={results} />];
  } else if (what === "team-sheets") {
    options = teams.map((t) => [t.id, `${t.number}. ${t.name}`]);
    pages = teams.filter((t) => !filter || t.id === filter).map((t) => <TeamSheet key={t.id} state={state} results={results} teamId={t.id} places={places} detail={detail} comments={comments} />);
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
              <Button kind="main" icon="print" disabled={!pages.length} onClick={() => window.print()}>
                Print {plural(pages.length, "page")}
              </Button>
            </>
          }
        />
        {what === "team-sheets" && access.at("scorer") ? (
          <div className="row" style={{ gap: "1.25rem" }}>
            <Check label="Show places" checked={places} onChange={setPlaces} />
            <Check label="Show every criterion" checked={detail} onChange={setDetail} />
            <Check label="Show comments" checked={comments} onChange={setComments} />
          </div>
        ) : null}
        {!pages.length ? <Empty title="Nothing to print yet" /> : null}
      </div>
      <div className="paper">{pages}</div>
    </>
  );
}

/** Browsers that print this line in the margin of every page by themselves (see @page in styles.css). */
const inMargin = "CSSMarginRule" in window;

const pad = (n: number) => String(n).padStart(2, "0");
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
/** 7 as 07, the way the old reports number teams and tests. */
const no = (n = "") => (/^\d$/.test(n) ? `0${n}` : n);
/** 2026-09-13 as 13-09-2026. */
const dmy = (iso: string) => iso.split("-").reverse().join("-");
const scheduled = (a: Activity) => (a.opens ? `${a.opens}${a.closes ? ` to ${a.closes}` : ""}` : "");

/**
 * All of these follow the reports of the old Access scoring system, which groups know well: the same
 * places, sizes and words. The measurements are in styles.css.
 */
function Page({ state, title, date = today(), note, wide, children }: { state: CompState; title?: string; date?: string; note?: string; wide?: boolean; children: ReactNode }) {
  return (
    <section className={`sheet-page ${wide ? "sheet-wide" : ""}`}>
      <header>
        <h1>{state.settings.name}</h1>
        {title ? (
          <div className="sheet-title">
            {note ? <small>{note}</small> : null}
            <h2>{title}</h2>
            <p>
              <b>{wide ? "Date:" : "DATE:"}</b> {dmy(date)}
            </p>
          </div>
        ) : null}
      </header>
      {children}
      <footer className={`made-with ${inMargin ? "no-print" : ""}`}>generated with TrophyBase.org</footer>
    </section>
  );
}

const Columns = ({ widths }: { widths: (number | null)[] }) => (
  <colgroup>
    {widths.map((w, i) => (
      <col key={i} style={w === null ? undefined : { width: `${w}pt` }} />
    ))}
  </colgroup>
);

/** Whoever was given this activity or its section. Those who may mark everything would be on every sheet. */
const judgesOf = (state: CompState, a: WithId<Activity>) =>
  state.members
    .filter((m) => m.active && m.role === "judge" && !m.activities?.includes("*") && judgeActivities(m, [a]).size)
    .map((m) => m.name)
    .join(", ");

/** Teams next to each other on a mark sheet. The table starts again below for the rest. */
const ACROSS = 36;

function JudgeSheet({ state, activity: a }: { state: CompState; activity: WithId<Activity> }) {
  const teams = state.teams.filter((t) => t.status !== "withdrawn" && takesPart(a, t));
  const s = a.scoring;
  const rows =
    s.kind === "criteria"
      ? s.criteria.map((c) => ({ name: c.name, note: c.kind === "deduct" ? "faults" : c.kind === "check" ? "✓ / ✗" : "", max: num(c.max) }))
      : s.kind === "tournament"
        ? []
        : cellsFor(s).map((_, i) => ({ name: s.kind === "placing" ? "Place" : s.attempts > 1 ? `Attempt ${i + 1}` : "Result", note: s.kind === "measure" ? (s.unit === "time" ? "min:sec" : (s.unitLabel ?? "")) : "", max: "" }));
  const chunks = Array.from({ length: Math.ceil(teams.length / ACROSS) }, (_, i) => Array.from({ length: ACROSS }, (_, j) => teams[i * ACROSS + j]));
  const matches = state.matches.get(a.id) ?? [];
  const team = (id?: string | null) => {
    const t = state.teams.find((x) => x.id === id);
    return t ? `${no(t.number)}. ${t.name}` : "";
  };
  return (
    <Page state={state} title="Judge Mark Sheet" wide>
      <table className="mark-head">
        <Columns widths={[49.5, 147.5, 101, 48, null]} />
        <thead>
          <tr>
            <th>Test No.</th>
            <th>Test Description</th>
            <th>Scheduled Time</th>
            <th>Status</th>
            <th>Judges</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="center">{no(a.number)}</td>
            <td>{a.name}</td>
            <td>{[scheduled(a), a.location].filter(Boolean).join(", ")}</td>
            <td className="center">Yes</td>
            <td>{judgesOf(state, a)}</td>
          </tr>
          <tr>
            <th colSpan={5}>Base Instructions</th>
          </tr>
          {a.instructions ? (
            <tr>
              <td colSpan={5} className="pre">
                {a.instructions}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {s.kind === "tournament" ? (
        <table className="mark-matches">
          <Columns widths={[60, null, 60, 60, null]} />
          <thead>
            <tr>
              <th>Pool</th>
              <th>Team</th>
              <th>Score</th>
              <th>Score</th>
              <th>Team</th>
            </tr>
          </thead>
          <tbody>
            {matches.map((m) => (
              <tr key={m.id}>
                <td>{m.stage === "pool" ? m.pool : "Knockout"}</td>
                <td>{team(m.a)}</td>
                <td className="center">{m.sa}</td>
                <td className="center">{m.sb}</td>
                <td>{team(m.b)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {rows.length
        ? chunks.map((chunk, i) => (
            <table key={i} className="mark-grid">
              <Columns widths={[120.5, 34, ...chunk.map(() => 17.5)]} />
              <thead>
                <tr>
                  <th>Team Number</th>
                  <th>Marks</th>
                  {chunk.map((t, j) => (
                    <td key={j} className={t && t.number.length > 2 ? "tight" : ""}>
                      {no(t?.number)}
                    </td>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, j) => (
                  <tr key={j}>
                    <td className="what">
                      {r.name}
                      {r.note ? ` (${r.note})` : ""}
                    </td>
                    <td>{r.max}</td>
                    {chunk.map((_, k) => (
                      <td key={k} />
                    ))}
                  </tr>
                ))}
              </tbody>
              {s.kind === "criteria" ? (
                <tbody className="sum">
                  <tr>
                    <th>Total</th>
                    <td>{num(s.criteria.reduce((n, c) => n + c.max, 0))}</td>
                    {chunk.map((_, k) => (
                      <td key={k} />
                    ))}
                  </tr>
                </tbody>
              ) : null}
            </table>
          ))
        : null}
    </Page>
  );
}

function Itinerary({ state, activities }: { state: CompState; activities: WithId<Activity>[] }) {
  return (
    <Page state={state} title="TEST ITINERARY">
      <table className="itinerary">
        <Columns widths={[49, 147, 101, 48.5, null]} />
        <thead>
          <tr>
            <th>TEST NO</th>
            <th>TEST DESCRIPTION</th>
            <th>SCHEDULED TIME</th>
            <th>STATUS</th>
            <th>JUDGES</th>
          </tr>
        </thead>
        <tbody>
          {activities.map((a) => (
            <tr key={a.id}>
              <td className="center">{no(a.number)}</td>
              <td>{a.name}</td>
              <td>{scheduled(a)}</td>
              <td className="center">Yes</td>
              <td>{judgesOf(state, a)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Page>
  );
}

function Ranking({ children }: { children: ReactNode }) {
  return (
    <table className="ranking">
      <Columns widths={[57, 59, 235, 58]} />
      <thead>
        <tr>
          <th>POSITION</th>
          <th>TEAM NO</th>
          <th>TEAM NAME</th>
          <th className="num">MARK</th>
        </tr>
      </thead>
      {children}
    </table>
  );
}

function Ranked({ state, row }: { state: CompState; row: Results["trophies"][number]["rows"][number] }) {
  const team = state.teams.find((x) => x.id === row.teamId)!;
  return (
    <tr>
      <td className="num">{row.place}</td>
      <td className="center">{no(team.number)}</td>
      <td>{team.name}</td>
      <td className="num">{formatPoints(row.total, state.settings.decimals)}</td>
    </tr>
  );
}

function Standings({ state, t }: { state: CompState; t: Results["trophies"][number] }) {
  const missing = t.rows.reduce((n, r) => n + r.missing.length, 0);
  return (
    <Page state={state} title={t.trophy.name} note={missing ? `Provisional: ${plural(missing, "sheet")} outstanding` : undefined}>
      <Ranking>
        <tbody>
          {t.rows.map((r) => (
            <Ranked key={r.teamId} state={state} row={r} />
          ))}
        </tbody>
      </Ranking>
    </Page>
  );
}

function Winners({ state, results }: { state: CompState; results: Results }) {
  return (
    <Page state={state} title="WINNERS">
      <Ranking>
        {results.trophies.map((t) => (
          <tbody key={t.trophy.id}>
            <tr>
              <th colSpan={4}>{t.trophy.name}</th>
            </tr>
            {t.rows
              .filter((r) => r.place <= t.trophy.places && r.total > 0)
              .map((r) => (
                <Ranked key={r.teamId} state={state} row={r} />
              ))}
          </tbody>
        ))}
      </Ranking>
    </Page>
  );
}

function TeamSheet({ state, results, teamId, places, detail, comments }: { state: CompState; results: Results; teamId: string; places: boolean; detail: boolean; comments: boolean }) {
  const { decimals, startDate, endDate, footnote } = state.settings;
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
  const half = Math.ceil(rows.length / 2);
  const test = (x: (typeof rows)[number] | undefined) => (
    <>
      <td className="center">{no(x?.a.number)}</td>
      <td>{x?.a.name}</td>
      <td className="num">{x ? num(x.worth) : null}</td>
      <td className="num">{!x ? null : x.r.progress === "none" ? "–" : x.r.progress === "excused" ? "Exc." : num(x.r.points)}</td>
    </>
  );
  const more = rows.flatMap((x) => {
    const marks = detail ? marksFor(state, x.a, teamId) : [];
    const comment = comments ? x.comment : "";
    return marks.length || comment ? [{ ...x, marks, comment }] : [];
  });
  const now = today();
  return (
    <Page state={state}>
      <dl className="team-head">
        <dt>TEAM NO:</dt>
        <dd>{no(team.number)}</dd>
        <dt>GROUP NAME:</dt>
        <dd>{team.name}</dd>
        <dt>DATE:</dt>
        <dd>{dmy(endDate && endDate < now ? endDate : now)}</dd>
      </dl>
      {startDate || endDate ? (
        <dl className="team-line">
          <dt>COMPETITION DATES:</dt>
          <dd>{[...new Set([startDate, endDate])].flatMap((d) => (d ? [dmy(d)] : [])).join(" to ")}</dd>
        </dl>
      ) : null}
      <dl className="team-line">
        <dt>TROPHY POSITIONS:</dt>
        <dd>
          <table className="team-trophies">
            <Columns widths={[134, 62, ...(places ? [62] : [])]} />
            <thead>
              <tr>
                <th>TROPHY NAME</th>
                <th>YOUR SCORE</th>
                {places ? <th>YOUR POSITION</th> : null}
              </tr>
            </thead>
            <tbody>
              {trophies.map(({ t, r }) => (
                <tr key={t.trophy.id}>
                  <td>{t.trophy.name}</td>
                  <td className="num">{formatPoints(r.total, decimals)}</td>
                  {places ? <td className="num">{r.total > 0 || !r.missing.length ? r.place : "–"}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </dd>
      </dl>
      <table className="team-tests">
        <Columns widths={[34.5, 143.5, 40, 39.5, 33.5, 144.5, 39.5, 40]} />
        <thead>
          <tr>
            {[0, 1].map((i) => (
              <Fragment key={i}>
                <th>NO</th>
                <th>TEST DESCRIPTION</th>
                <th>MAX SCORE</th>
                <th>YOUR SCORE</th>
              </Fragment>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, half).map((x, i) => (
            <tr key={x.a.id}>
              {test(x)}
              {test(rows[half + i])}
            </tr>
          ))}
        </tbody>
      </table>
      <table className="team-total">
        <Columns widths={[42.5, null, 40, 40]} />
        <tbody>
          {trophies
            .filter(({ t }) => t.trophy.overall)
            .map(({ t, r }) => (
              <tr key={t.trophy.id}>
                <th>TOTAL</th>
                <td>{t.trophy.name}</td>
                <td className="num">{num(t.max)}</td>
                <td className="num">{formatPoints(r.total, decimals)}</td>
              </tr>
            ))}
          <tr className="foot">
            <td colSpan={4}>{footnote}</td>
          </tr>
        </tbody>
      </table>
      {more.length ? (
        <table className="team-more">
          <Columns widths={[34.5, null, 40, 40]} />
          <thead>
            <tr>
              <th>NO</th>
              <th>{detail ? (comments ? "MARKS AND COMMENTS" : "MARKS") : "COMMENTS"}</th>
              <th>MAX SCORE</th>
              <th>YOUR SCORE</th>
            </tr>
          </thead>
          <tbody>
            {more.map(({ a, r, worth, marks, comment }) => (
              <Fragment key={a.id}>
                <tr>
                  <td className="center">{no(a.number)}</td>
                  <td>
                    <b>{a.name}</b>
                  </td>
                  <td className="num">{num(worth)}</td>
                  <td className="num">{num(r.points)}</td>
                </tr>
                {marks.map((m, i) => (
                  <tr key={i}>
                    <td />
                    <td>{m.name}</td>
                    <td className="num">{m.max}</td>
                    <td className="num">{m.points}</td>
                  </tr>
                ))}
                {comment ? (
                  <tr>
                    <td />
                    <td>
                      <i>{comment}</i>
                    </td>
                    <td />
                    <td />
                  </tr>
                ) : null}
              </Fragment>
            ))}
          </tbody>
        </table>
      ) : null}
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
    <Page state={state} title="OUTSTANDING TESTS">
      <table className="itinerary">
        <Columns widths={[49, 197, null]} />
        <thead>
          <tr>
            <th>TEST NO</th>
            <th>TEST DESCRIPTION</th>
            <th>TEAMS STILL TO BE MARKED</th>
          </tr>
        </thead>
        <tbody>
          {list.map(({ a, missing }) => (
            <tr key={a.id}>
              <td className="center">{no(a.number)}</td>
              <td>{a.name}</td>
              <td>{missing.length === results.activities.get(a.id)!.rows.size ? "All teams" : missing.map(no).join(", ")}</td>
            </tr>
          ))}
          {!list.length ? (
            <tr>
              <td />
              <td>Everything is marked.</td>
              <td />
            </tr>
          ) : null}
        </tbody>
      </table>
    </Page>
  );
}
