import {
  cellsFor,
  criterionPoints,
  formatPoints,
  scoreActivity,
  scoreKey,
  sheetKey,
  takesPart,
  type Activity,
  type ActivityResult,
  type ActivityRow,
  type Criterion,
  type Id,
  type Outcome,
  type Sheet,
  type Team,
  type WithId,
} from "@trophybase/core";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Link, Route, Switch, useLocation } from "wouter";
import { describeScoring, formatTime, formatValue, num, ordinal, parseNumber, parseTime, plural } from "../lib/format.ts";
import { useAccess, useClient, useComp, useDoc, usePreference } from "../lib/hooks.ts";
import { kindIcon, SectionMark, sectionOf, toned } from "../icons.tsx";
import { Button, Confirm, Empty, Field, Icon, Input, Notice, NumberInput, PageHead, Select, Tabs, TeamNumber, Textarea } from "../ui.tsx";
import { TournamentPage } from "./tournament.tsx";

export function ScorePages() {
  return (
    <Switch>
      <Route path="/score/:activity/:team">{(p) => <SheetPage activityId={p.activity} teamId={p.team} />}</Route>
      <Route path="/score/:activity">{(p) => <ActivityPage id={p.activity} />}</Route>
      <Route>
        <ActivityList />
      </Route>
    </Switch>
  );
}

const OUTCOMES: Record<Outcome, string> = {
  dns: "Did not take part",
  dnf: "Did not finish",
  dq: "Disqualified",
  excused: "Excused",
};

const finished = (r: ActivityRow) => r.progress === "complete" || r.progress === "excused";

function ActivityList() {
  const state = useComp();
  const access = useAccess();
  const [search, setSearch] = useState("");
  const [mineOnly, setMineOnly] = usePreference("unfinished-only", false);
  const client = useClient();
  // Sections somebody opened or shut themselves. The others are open until everything in them is done.
  const [folded, setFolded] = usePreference<Record<string, boolean>>(`folded-${client.session.compId}`, {});
  const list = state.activities.filter((a) => a.status !== "draft" && access.scope.has(a.id));
  const results = useMemo(() => new Map(list.map((a) => [a.id, scoreActivity(state, a)])), [state, access]);
  const done = (a: WithId<Activity>) => [...results.get(a.id)!.rows.values()].filter(finished).length;
  const words = search.trim().toLowerCase();
  const shown = list.filter((a) => (!words || `${a.number} ${a.name}`.toLowerCase().includes(words)) && (!mineOnly || done(a) < results.get(a.id)!.rows.size));
  const groups = [...state.sections, null]
    .map((s) => ({ s, items: shown.filter((a) => (s ? a.sectionId === s.id : !state.sections.some((x) => x.id === a.sectionId))) }))
    .filter((g) => g.items.length);

  return (
    <main className="page">
      <PageHead title="Activities" />
      {list.length > 8 ? (
        <div className="row row-tight">
          <div className="grow">
            <Input type="search" aria-label="Find an activity" placeholder="Find an activity by name or number" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Button icon="progress" aria-pressed={mineOnly} className="btn-toggle nowrap" onClick={() => setMineOnly(!mineOnly)}>
            Unfinished only
          </Button>
        </div>
      ) : null}
      {!list.length ? (
        <Empty icon="activities" title={state.activities.length ? "No activities are assigned to you yet" : "No activities yet"}>
          <p>{access.at("admin") ? "Add them under Set up." : "Ask the organisers to assign you, then check back here."}</p>
        </Empty>
      ) : null}
      {list.length && !shown.length ? <Empty title={words ? "Nothing matches" : "Everything is marked"} /> : null}
      {groups.map(({ s, items }) => {
        const id = s?.id ?? "none";
        const ready = items.filter((a) => done(a) === results.get(a.id)!.rows.size && done(a) > 0).length;
        const open = !!words || groups.length === 1 || !(folded[id] ?? ready === items.length);
        return (
        <details key={id} className="group" open={open} onToggle={(e) => e.currentTarget.open !== open && !words && setFolded({ ...folded, [id]: !e.currentTarget.open })} {...toned(s)}>
          <summary className="with-mark">
            <SectionMark section={s} />
            <h2>{s?.name ?? "Other"}</h2>
            <span className="soft">
              {ready} of {items.length} done
            </span>
            <Icon name="open" />
          </summary>
          <ul className="list list-wide">
            {items.map((a) => {
              const total = results.get(a.id)!.rows.size;
              const n = done(a);
              return (
                <li key={a.id}>
                  <Link className="item" href={`/score/${a.id}`}>
                    <span className="ref">{a.number}.</span>{" "}
                    <span className="item-main">
                      <strong>{a.name}</strong>
                      <span>{[a.opens && `${a.opens}${a.closes ? `–${a.closes}` : ""}`, a.location, `out of ${num(results.get(a.id)!.max)}`].filter(Boolean).join(" · ")}</span>
                    </span>
                    {a.status === "locked" ? (
                      <span className="tag">
                        <Icon name="lock" />
                        Locked
                      </span>
                    ) : null}
                    <span className="meter">
                      {n} of {total}
                      <i style={{ "--done": `${total ? (n / total) * 100 : 0}%` } as object} />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </details>
        );
      })}
    </main>
  );
}

/** Why this person cannot mark this activity right now, if they cannot. */
function useBlocked(activity: Activity | undefined, id: Id): string | null {
  const access = useAccess();
  const { settings } = useComp();
  if (!activity) return "This activity no longer exists.";
  if (!access.at("judge")) return "You can look, but not change marks.";
  if (access.at("admin")) return null;
  if (settings.frozen) return "Marks are frozen.";
  if (activity.status === "locked") return "This activity is locked. Ask an admin if something has to change.";
  if (!access.scope.has(id)) return "You are not assigned to this activity.";
  return null;
}

function ActivityPage({ id }: { id: Id }) {
  const state = useComp();
  const access = useAccess();
  const activity = state.activities.find((a) => a.id === id);
  const blocked = useBlocked(activity, id);
  const [view, setView] = usePreference<"list" | "table">("score-view", "list");
  if (!activity) return <Gone />;
  const result = scoreActivity(state, activity);
  const tournament = activity.scoring.kind === "tournament";

  return (
    <main className={`page ${view === "table" && !tournament ? "page-wide" : ""}`}>
      <PageHead
        back={
          <Link className="crumb" href="/score">
            ← All activities
          </Link>
        }
        title={
          <span className="with-mark">
            <SectionMark section={sectionOf(state, activity)} /> {activity.number}. {activity.name}
          </span>
        }
        actions={
          !tournament && access.runs(id) ? (
            <Tabs
              label="View"
              value={view}
              onChange={setView}
              options={[
                ["list", <><Icon name="teams" /> Team by team</>],
                ["table", <><Icon name="table" /> Whole table</>],
              ]}
            />
          ) : null
        }
      >
        <Icon name={kindIcon(activity)} /> {describeScoring(activity)}, out of {num(result.max)}
        {result.worth !== result.max ? `, worth ${num(result.worth)}` : ""}
      </PageHead>
      {activity.instructions ? (
        <details className="panel" open={!access.runs(id)}>
          <summary>
            <Icon name="book" /> Judge's instructions
          </summary>
          <p className="pre" style={{ marginTop: ".5rem" }}>
            {activity.instructions}
          </p>
        </details>
      ) : null}
      {blocked ? <Notice kind="warn">{blocked}</Notice> : null}
      {!state.teams.length ? <Empty icon="teams" title="No teams yet">Teams are added under Set up.</Empty> : null}
      {tournament ? (
        <TournamentPage activity={activity} result={result} blocked={!!blocked} />
      ) : view === "table" && access.runs(id) ? (
        <TableEntry activity={activity} result={result} blocked={!!blocked} />
      ) : (
        <TeamList activity={activity} result={result} />
      )}
    </main>
  );
}

const Gone = () => (
  <main className="page">
    <Empty title="This is no longer here">
      <Link href="/score">See all activities</Link>
    </Empty>
  </main>
);

function TeamList({ activity, result }: { activity: WithId<Activity>; result: ActivityResult }) {
  const state = useComp();
  const client = useClient();
  const [search, setSearch] = useState("");
  const words = search.trim().toLowerCase();
  const teams = state.teams.filter((t) => result.rows.has(t.id) && (!words || t.number === words || t.name.toLowerCase().includes(words)));
  return (
    <>
      {result.rows.size > 12 ? <Input type="search" inputMode="text" aria-label="Find a team" placeholder="Find a team by number or name" value={search} onChange={(e) => setSearch(e.target.value)} /> : null}
      <ul className="list">
        {teams.map((t) => {
          const r = result.rows.get(t.id)!;
          const sheet = state.sheets.get(sheetKey(activity.id, t.id));
          return (
            <li key={t.id}>
              <Link className="item" href={`/score/${activity.id}/${t.id}`}>
                <TeamNumber n={t.number} />
                <span className="item-main">
                  <strong>{t.name}</strong>
                  {r.outcome ? <span>{OUTCOMES[r.outcome]}</span> : r.value !== null && activity.scoring.kind !== "criteria" ? <span>{formatValue(activity.scoring, r.value)}</span> : null}
                </span>
                {client.isWaiting("sheet", sheetKey(activity.id, t.id)) ? <span className="tag"><Icon name="sending" /> On this device</span> : null}
                {r.warnings.length ? <span className="tag tag-bad"><Icon name="bad" /> Check</span> : null}
                {sheet?.status === "verified" ? (
                  <span className="tag tag-good"><Icon name="verified" /> Verified</span>
                ) : finished(r) ? (
                  <span className="tag tag-good"><Icon name="check" /> Done</span>
                ) : r.progress === "partial" ? (
                  <span className="tag tag-warn"><Icon name="score" /> Started</span>
                ) : null}
                <span className="total-cell num">{r.progress === "none" ? "–" : num(r.points)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      {!teams.length && words ? <Empty title="No team matches" /> : null}
    </>
  );
}

function SheetPage({ activityId, teamId }: { activityId: Id; teamId: Id }) {
  const state = useComp();
  const client = useClient();
  const access = useAccess();
  const [, go] = useLocation();
  const activity = state.activities.find((a) => a.id === activityId);
  const team = state.teams.find((t) => t.id === teamId);
  const key = sheetKey(activityId, teamId);
  const sheetDoc = useDoc("sheet", key);
  const sheet: Sheet = sheetDoc?.data ?? { status: "open" };
  const blockedActivity = useBlocked(activity, activityId);
  const blocked = blockedActivity ?? (sheet.status === "verified" && !access.runs(activityId) ? "This sheet has been verified. Ask a scorer if something has to change." : null);
  const [asking, setAsking] = useState(false);
  const [more, setMore] = useState(false);
  if (!activity || !team) return <Gone />;
  if (activity.scoring.kind === "tournament") return <ActivityPage id={activityId} />;

  const result = scoreActivity(state, activity);
  const row = result.rows.get(teamId);
  const others = state.teams.filter((t) => result.rows.has(t.id));
  const at = others.findIndex((t) => t.id === teamId);
  const next = [...others.slice(at + 1), ...others.slice(0, Math.max(0, at))].find((t) => !finished(result.rows.get(t.id)!));
  const judge = activity.panel ? client.me.id : "";
  const cells = state.scores.get(key);
  const blanks = cellsFor(activity.scoring).filter((c) => !cells?.get(c)?.has(judge) && !(judge === "" && cells?.get(c)?.size)).length;
  const optional = activity.scoring.kind === "measure"; // spare attempts are allowed
  const typedTotal = typeof sheet.total === "number";
  const save = (change: Partial<Sheet>) => void client.update("sheet", key, change, { status: "open" }).catch(() => {});
  const section = sectionOf(state, activity);

  const handIn = () => {
    save({ status: "done" });
    setAsking(false);
    go(next ? `/score/${activityId}/${next.id}` : `/score/${activityId}`);
    scrollTo(0, 0);
  };

  return (
    <main className="page page-narrow page-sheet" {...toned(section)}>
      <div className="sheet-top">
        <Link className="crumb" href={`/score/${activityId}`}>
          ← {activity.name}
        </Link>
        <span className="row row-tight">
          <Step to={others[at - 1]} label="Previous team" sign="left" activityId={activityId} />
          <Step to={others[at + 1]} label="Next team" sign="right" activityId={activityId} />
        </span>
      </div>
      <div className="sheet-head">
        <TeamNumber n={team.number} size="big" />
        <div>
          <h2>{team.name}</h2>
          <span className="soft with-mark">
            <SectionMark section={section} small /> {activity.number}. {activity.name}
          </span>
        </div>
      </div>
      {!row ? <Notice kind="warn">This team does not take part in this activity.</Notice> : null}
      {blocked ? <Notice kind="warn">{blocked}</Notice> : null}
      {sheetDoc?.alts?.length ? <Notice kind="warn">Two people handed in different sheets for this team. A scorer has to settle it.</Notice> : null}
      {row?.warnings.map((w) => (
        <Notice key={w} kind="bad">
          {w}
        </Notice>
      ))}
      {typedTotal ? (
        <Notice action={blocked ? null : <Button className="btn-small" onClick={() => save({ total: null })}>Use separate marks</Button>}>
          Only a total of <strong>{num(sheet.total!)}</strong> was captured from paper. It counts instead of the marks below.
        </Notice>
      ) : null}
      {sheet.outcome ? (
        <Notice kind="warn" action={blocked ? null : <Button className="btn-small" onClick={() => save({ outcome: null })}>Undo</Button>}>
          {OUTCOMES[sheet.outcome]}
          {sheet.outcome === "excused" ? ": left out, so it does not count against this team." : sheet.outcome === "dnf" ? "." : ": scores 0."}
        </Notice>
      ) : null}
      {activity.instructions ? (
        <details>
          <summary>
            <Icon name="book" /> Judge's instructions
          </summary>
          <p className="pre small" style={{ marginTop: ".5rem" }}>
            {activity.instructions}
          </p>
        </details>
      ) : null}
      {activity.panel ? <Notice>Every judge marks on their own. The average counts.</Notice> : null}

      <div className="list" key={key}>
        <Marks activity={activity} teamId={teamId} judge={judge} disabled={!!blocked || typedTotal} />
      </div>

      <div className="row">
        {!more ? (
          <Button kind="quiet" icon="more" onClick={() => setMore(true)}>
            Comment, penalty or no-show…
          </Button>
        ) : null}
        {!more && sheet.comment ? <span className="soft small">“{sheet.comment}”</span> : null}
        {!more && sheet.penalty ? <span className="tag tag-warn">−{num(sheet.penalty)} penalty</span> : null}
      </div>
      {more ? <Extras key={`x${key}`} sheet={sheet} max={result.max} disabled={!!blocked} canTotal={access.runs(activityId)} onSave={save} /> : null}

      <div className="sheet-foot">
        <div className="grow">
          <span className="total">
            {row ? formatPoints(row.points, row.points % 1 ? 2 : 0) : "–"}
            <small> / {num(result.worth)}</small>
          </span>
          {activity.scoring.kind === "measure" && row?.value != null ? (
            <div className="small soft">
              {formatValue(activity.scoring, row.value)}
              {row.place ? `, ${ordinal(row.place)} so far` : ""}
            </div>
          ) : null}
        </div>
        {!blocked && access.runs(activityId) && sheet.status === "done" ? <Button icon="verified" onClick={() => save({ status: "verified" })}>Verify</Button> : null}
        {sheet.status === "open" ? (
          <Button kind="main" big icon="check" disabled={!!blocked || !row} onClick={() => (blanks && !typedTotal && !sheet.outcome && !(optional && row?.value != null) ? setAsking(true) : handIn())}>
            Hand in
          </Button>
        ) : (
          <>
            <span className="tag tag-good">
              <Icon name={sheet.status === "verified" ? "verified" : "check"} /> {sheet.status === "verified" ? "Verified" : "Handed in"}
            </span>
            {next ? (
              <Link className="btn btn-main" href={`/score/${activityId}/${next.id}`} onClick={() => scrollTo(0, 0)}>
                Next: {next.number}
                <Icon name="right" />
              </Link>
            ) : null}
          </>
        )}
      </div>
      {asking ? (
        <Confirm title={`${plural(blanks, "mark is", "marks are")} still blank`} action="Hand in anyway" onConfirm={handIn} onClose={() => setAsking(false)}>
          <p>Blanks count as 0. You can still fill them in afterwards.</p>
        </Confirm>
      ) : null}
    </main>
  );
}

function Step({ to, label, sign, activityId }: { to?: WithId<Team>; label: string; sign: "left" | "right"; activityId: Id }) {
  if (!to) {
    return (
      <span className="btn btn-icon" aria-hidden style={{ opacity: 0.3 }}>
        <Icon name={sign} />
      </span>
    );
  }
  return (
    <Link className="btn btn-icon" aria-label={`${label}, ${to.number} ${to.name}`} href={`/score/${activityId}/${to.id}`}>
      <Icon name={sign} />
    </Link>
  );
}

function Marks({ activity, teamId, judge, disabled }: { activity: WithId<Activity>; teamId: Id; judge: string; disabled: boolean }) {
  const client = useClient();
  const s = activity.scoring;
  const put = (cell: string, v: number | null) => void client.put("score", scoreKey(activity.id, teamId, cell, judge), v === null ? null : { v }).catch(() => {});
  if (s.kind === "criteria") {
    if (!s.criteria.length) return <Empty title="No criteria yet">Add them under Set up.</Empty>;
    return s.criteria.map((c) => <CriterionInput key={c.id} criterion={c} cell={scoreKey(activity.id, teamId, c.id, judge)} disabled={disabled} onMark={(v) => put(c.id, v)} />);
  }
  if (s.kind === "tournament") return null;
  const names = s.kind === "placing" ? ["Finishing place"] : s.attempts > 1 ? cellsFor(s).map((_, i) => `Attempt ${i + 1}`) : [s.unit === "time" ? "Time" : "Result"];
  return cellsFor(s).map((cell, i) => (
    <MeasureInput
      key={cell}
      name={names[i]!}
      unit={s.kind === "measure" ? (s.unit === "time" ? "min:sec" : (s.unitLabel ?? "")) : "1, 2, 3…"}
      time={s.kind === "measure" && s.unit === "time"}
      whole={s.kind === "placing"}
      cell={scoreKey(activity.id, teamId, cell, judge)}
      disabled={disabled}
      onMark={(v) => put(cell, v)}
    />
  ));
}

function CriterionInput({ criterion: c, cell, disabled, onMark }: { criterion: Criterion; cell: string; disabled: boolean; onMark: (v: number | null) => void }) {
  const doc = useDoc("score", cell);
  const v = doc?.data?.v ?? null;
  const step = c.step ?? 1;
  const toggle = (n: number) => onMark(v === n ? null : n);
  let input;
  if (c.kind === "check") {
    input = (
      <div className="keys keys-two">
        {([["Yes", 1], ["No", 0]] as const).map(([label, n]) => (
          <button key={n} type="button" className="key with-icon" disabled={disabled} aria-pressed={v !== null && !!v === !!n} onClick={() => toggle(n)}>
            <Icon name={n ? "check" : "close"} /> {label}
          </button>
        ))}
      </div>
    );
  } else if (c.kind === "choice") {
    const chosen = c.options?.findIndex((o) => o.points === v);
    input = (
      <div className="options">
        {c.options?.map((o, i) => (
          <button key={i} type="button" className="key option" disabled={disabled} aria-pressed={i === chosen} onClick={() => toggle(o.points)}>
            <span>{o.label}</span>
            <span>{num(o.points)}</span>
          </button>
        ))}
      </div>
    );
  } else if (c.kind === "points" && step === 1 && c.max <= 10 && Number.isInteger(c.max)) {
    input = (
      <div className="keys">
        {Array.from({ length: c.max + 1 }, (_, n) => (
          <button key={n} type="button" className="key" disabled={disabled} aria-pressed={v === n} onClick={() => toggle(n)}>
            {n}
          </button>
        ))}
      </div>
    );
  } else {
    const by = c.kind === "points" ? step : 1;
    const top = c.kind === "points" ? c.max : c.kind === "count" ? Math.ceil(c.max / (c.each || 1)) : Infinity;
    const start = c.kind === "points" ? c.max : 0;
    input = (
      <div className="stepper">
        <button type="button" className="key" aria-label="Less" disabled={disabled || v === 0} onClick={() => onMark(v === null ? start : Math.max(0, v - by))}>
          <Icon name="minus" />
        </button>
        <NumberInput aria-label={c.name} value={v} disabled={disabled} placeholder={c.kind === "deduct" ? "faults" : c.kind === "count" ? "how many" : `0 to ${num(c.max)}`} onChange={onMark} onFocus={(e) => e.target.select()} />
        <button type="button" className="key" aria-label="More" disabled={disabled || (v !== null && v >= top)} onClick={() => onMark(v === null ? (c.kind === "deduct" ? 0 : Math.min(top, by)) : Math.min(top, v + by))}>
          <Icon name="plus" />
        </button>
      </div>
    );
  }
  return (
    <div className={`criterion ${v === null ? "is-blank" : ""}`} role="group" aria-label={c.name}>
      <div className="criterion-head">
        <strong>{c.name}</strong>
        <span className="soft nowrap">
          {v !== null && (c.kind === "deduct" || c.kind === "count") ? `${num(criterionPoints(c, v))} / ` : ""}
          {num(c.max)}
        </span>
      </div>
      {c.kind === "deduct" ? <span className="small soft">Count the faults. Each one costs {num(c.each ?? 1)}.</span> : null}
      {c.kind === "count" && c.each !== 1 ? <span className="small soft">{num(c.each ?? 1)} each.</span> : null}
      {c.hint ? <span className="small soft">{c.hint}</span> : null}
      {doc?.alts?.length ? <span className="tag tag-warn">Marked differently by two people</span> : null}
      {input}
    </div>
  );
}

function MeasureInput({ name, unit, time, whole, cell, disabled, onMark }: { name: string; unit: string; time: boolean; whole: boolean; cell: string; disabled: boolean; onMark: (v: number | null) => void }) {
  const v = useDoc("score", cell)?.data?.v ?? null;
  return (
    <div className={`criterion ${v === null ? "is-blank" : ""}`}>
      <div className="criterion-head">
        <strong>{name}</strong>
        <span className="soft">{unit}</span>
      </div>
      <ValueInput key={cell} label={name} value={v} time={time} whole={whole} disabled={disabled} onChange={onMark} />
    </div>
  );
}

/** Saves when you leave the box or press Enter, so "1:2" is never stored on the way to "1:23". */
function ValueInput({ label, value, time, whole, disabled, onChange, ...rest }: { label: string; value: number | null; time: boolean; whole?: boolean; disabled?: boolean; onChange: (v: number | null) => void } & Record<`data-${string}`, unknown>) {
  const show = (v: number | null) => (v === null ? "" : time ? formatTime(v) : String(v));
  const [text, setShown] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  // Enter saves and moves on, which also leaves the box: the second of the two must find nothing to do.
  const typed = useRef<string | null>(null);
  const setText = (t: string | null) => {
    typed.current = t;
    setShown(t);
  };
  const commit = () => {
    const text = typed.current;
    if (text === null) return;
    const v = text.trim() === "" ? null : time ? parseTime(text) : parseNumber(text);
    const wrong = text.trim() !== "" && (v === null || (!!whole && (!Number.isInteger(v) || v < 1)));
    setBad(wrong);
    if (wrong) return;
    if (v !== value) onChange(v);
    setText(null);
  };
  return (
    <>
      <input
        className={`input input-number ${bad ? "input-bad" : ""}`}
        aria-label={label}
        aria-invalid={bad}
        inputMode={time ? "text" : "decimal"}
        placeholder={time ? "1:23.4" : ""}
        value={text ?? show(value)}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        {...rest}
      />
      {bad ? <span className="field-error">{time ? "Not saved. Type minutes and seconds, like 1:23.4" : whole ? "Not saved. Type a place, like 3" : "Not saved. Type a number"}</span> : null}
    </>
  );
}

function Extras({ sheet, max, disabled, canTotal, onSave }: { sheet: Sheet; max: number; disabled: boolean; canTotal: boolean; onSave: (c: Partial<Sheet>) => void }) {
  const [comment, setComment] = useState(sheet.comment ?? "");
  return (
    <div className="panel stack">
      <Field label="Comment for the team or scorers">
        <Textarea value={comment} disabled={disabled} onChange={(e) => setComment(e.target.value)} onBlur={() => comment !== (sheet.comment ?? "") && onSave({ comment })} />
      </Field>
      <div className="cols">
        <Field label="Marks to take off">
          <NumberInput value={sheet.penalty || null} disabled={disabled} onChange={(v) => onSave({ penalty: Math.max(0, v ?? 0) })} />
        </Field>
        <Field label="What happened?">
          <Select value={sheet.outcome ?? ""} disabled={disabled} onChange={(e) => onSave({ outcome: (e.target.value || null) as Outcome | null })}>
            <option value="">Took part as normal</option>
            {Object.entries(OUTCOMES).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        {canTotal ? (
          <Field label={`Only a total, out of ${num(max)}`} hint="For paper sheets without separate marks.">
            <NumberInput value={sheet.total ?? null} disabled={disabled} onChange={(v) => onSave({ total: v })} />
          </Field>
        ) : null}
      </div>
    </div>
  );
}

/** Every team at once, for typing in a pile of paper sheets. Enter and the arrow keys move around. */
function TableEntry({ activity, result, blocked }: { activity: WithId<Activity>; result: ActivityResult; blocked: boolean }) {
  const state = useComp();
  const client = useClient();
  const s = activity.scoring;
  const teams = state.teams.filter((t) => takesPart(activity, t) && t.status !== "withdrawn");
  const judge = activity.panel ? client.me.id : "";
  const columns: { cell: string; name: string; max?: number; time?: boolean; note?: string }[] =
    s.kind === "criteria"
      ? s.criteria.map((c) => ({ cell: c.id, name: c.name, max: c.max, note: { points: "", check: "1 or 0", count: "how many", choice: c.options?.map((o) => num(o.points)).join(" "), deduct: "faults" }[c.kind] }))
      : s.kind === "measure"
        ? cellsFor(s).map((cell, i) => ({ cell, name: s.attempts > 1 ? `Attempt ${i + 1}` : "Result", time: s.unit === "time", note: s.unit === "time" ? "min:sec" : s.unitLabel }))
        : [{ cell: "place", name: "Place" }];

  const move = (e: KeyboardEvent<HTMLElement>) => {
    const box = (e.target as HTMLElement).closest<HTMLInputElement>("input[data-at]");
    if (!box) return;
    const [r, c] = box.dataset.at!.split(",").map(Number) as [number, number];
    const edge = (side: "start" | "end") => box.selectionStart === box.selectionEnd ? (side === "start" ? box.selectionStart === 0 : box.selectionEnd === box.value.length) : true;
    const to =
      e.key === "Enter" || e.key === "ArrowDown" ? [r + (e.shiftKey ? -1 : 1), c]
      : e.key === "ArrowUp" ? [r - 1, c]
      : e.key === "ArrowLeft" && edge("start") ? [r, c - 1]
      : e.key === "ArrowRight" && edge("end") ? [r, c + 1]
      : null;
    if (!to) return;
    const target = e.currentTarget.querySelector<HTMLInputElement>(`input[data-at="${to[0]},${to[1]}"]`);
    e.preventDefault();
    if (target) target.focus();
    else box.blur();
  };

  return (
    <>
      <p className="soft small no-print">Every mark is saved as you leave its box. Enter moves down, the arrow keys move around. "Total only" is for sheets without separate marks.</p>
      <div className="table-wrap" onKeyDown={move} style={{ maxHeight: "78dvh" }}>
        <table className="grid">
          <thead>
            <tr>
              <th>Team</th>
              {columns.map((c) => (
                <th key={c.cell} className="num">
                  {c.name}
                  <br />
                  <span className="nowrap">{[c.max !== undefined ? `/ ${num(c.max)}` : "", c.note].filter(Boolean).join(", ") || " "}</span>
                </th>
              ))}
              <th className="num">Total only</th>
              <th className="num">Points</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {teams.map((t, r) => {
              const key = sheetKey(activity.id, t.id);
              const row = result.rows.get(t.id)!;
              const sheet: Sheet = state.sheets.get(key) ?? { status: "open" };
              const save = (change: Partial<Sheet>) => void client.update("sheet", key, change, { status: "open" }).catch(() => {});
              return (
                <tr key={t.id}>
                  <td className="nowrap">
                    <Link href={`/score/${activity.id}/${t.id}`} tabIndex={-1} className="team">
                      <TeamNumber n={t.number} /> {t.name}
                    </Link>
                  </td>
                  {columns.map((c, i) => (
                    <td key={c.cell}>
                      <ValueInput
                        label={`${t.name}, ${c.name}`}
                        value={state.scores.get(key)?.get(c.cell)?.get(judge) ?? null}
                        time={!!c.time}
                        disabled={blocked}
                        data-at={`${r},${i}`}
                        onChange={(v) => void client.put("score", scoreKey(activity.id, t.id, c.cell, judge), v === null ? null : { v }).catch(() => {})}
                      />
                    </td>
                  ))}
                  <td>
                    <ValueInput label={`${t.name}, total only`} value={sheet.total ?? null} time={false} disabled={blocked} data-at={`${r},${columns.length}`} onChange={(v) => save({ total: v, status: v === null ? sheet.status : "done" })} />
                  </td>
                  <td className="num total-cell">
                    {row.warnings.length ? <span className="tag tag-bad" title={row.warnings.join("\n")}><Icon name="bad" /> Check</span> : null} {row.progress === "none" ? "–" : num(row.points)}
                  </td>
                  <td className="nowrap">
                    {row.outcome ? (
                      <span className="tag tag-warn">{OUTCOMES[row.outcome]}</span>
                    ) : sheet.status === "verified" ? (
                      <span className="tag tag-good"><Icon name="verified" /> Verified</span>
                    ) : finished(row) ? (
                      <Button icon="verified" className="btn-small" tabIndex={-1} disabled={blocked} onClick={() => save({ status: "verified" })}>
                        Verify
                      </Button>
                    ) : row.progress === "partial" ? (
                      <Button icon="check" className="btn-small" tabIndex={-1} disabled={blocked} title="Blanks count as 0" onClick={() => save({ status: "done" })}>
                        Hand in
                      </Button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
