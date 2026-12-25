import { activityMax, type Activity, type Award, type Criterion, type CriterionKind, type Id, type Scoring } from "@trophybase/core";
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { num } from "../lib/format.ts";
import { useClient, useComp, useTask } from "../lib/hooks.ts";
import { SectionMark, sectionOf } from "../icons.tsx";
import { Button, Check, Confirm, Empty, Field, IconButton, Input, MoreOptions, Notice, NumberInput, PageHead, Problem, Section, Select, Textarea } from "../ui.tsx";

const KINDS: Record<CriterionKind, string> = {
  points: "Marks out of a maximum",
  check: "Yes or no",
  count: "Count things",
  deduct: "Start full, lose per fault",
  choice: "Pick a level",
};

const START: Record<Scoring["kind"], Scoring> = {
  criteria: { kind: "criteria", criteria: [] },
  measure: { kind: "measure", unit: "number", unitLabel: "m", better: "high", attempts: 1, take: "best", award: { kind: "places", table: [10, 8, 6, 5, 4], finished: 2, attempted: 1 } },
  placing: { kind: "placing", award: { kind: "places", table: [10, 8, 6, 5, 4], finished: 2, attempted: 1 } },
  tournament: { kind: "tournament", win: 2, draw: 1, loss: 0, table: [15, 10, 5] },
};

export function ActivityEditor({ id }: { id: Id }) {
  const state = useComp();
  const stored = state.activities.find((a) => a.id === id);
  if (!stored) {
    return (
      <Empty title="This activity is no longer here">
        <Link href="/setup/activities">All activities</Link>
      </Empty>
    );
  }
  const { id: _, ...activity } = stored;
  return <Editor id={id} stored={activity} />;
}

function Editor({ id, stored }: { id: Id; stored: Activity }) {
  const state = useComp();
  const client = useClient();
  const [, go] = useLocation();
  // The version being edited, so that somebody else's change meanwhile can be pointed out.
  const [base, setBase] = useState(stored);
  const [form, setForm] = useState<Activity>(stored);
  const [removing, setRemoving] = useState(false);
  const task = useTask();
  const set = (c: Partial<Activity>) => setForm({ ...form, ...c });
  const changed = JSON.stringify(form) !== JSON.stringify(base);
  const overtaken = JSON.stringify(stored) !== JSON.stringify(base);
  const max = activityMax(form, state.matches.get(id));
  const marked = [...state.scores.keys(), ...state.sheets.keys()].some((k) => k.startsWith(`${id}/`)) || !!state.matches.get(id)?.length;
  const s = form.scoring;

  const save = () =>
    task.run(async () => {
      await client.put("activity", id, form);
      setBase(form);
    });

  return (
    <>
      <PageHead
        sticky
        back={
          <Link className="crumb" href="/setup/activities">
            ← All activities
          </Link>
        }
        title={
          <span className="with-mark">
            <SectionMark section={sectionOf(state, form)} /> {form.number}. {form.name || "Unnamed"}
          </span>
        }
        actions={
          <>
            <Button kind="danger" icon="remove" onClick={() => setRemoving(true)}>
              Remove
            </Button>
            <Button kind="main" icon={changed ? "save" : "check"} disabled={!changed || task.busy || !form.name.trim()} onClick={() => void save()}>
              {changed ? "Save" : "Saved"}
            </Button>
          </>
        }
      />
      <Problem>{task.error}</Problem>
      {overtaken ? (
        <Notice kind="warn" action={<Button className="btn-small" onClick={() => (setBase(stored), setForm(stored))}>Show theirs</Button>}>
          Somebody else changed this activity while you were editing. Saving replaces their version.
        </Notice>
      ) : null}
      <div className="sections">
        <Section title="Activity">
          <div className="cols-id">
            <Field label="Number">
              <Input value={form.number} onChange={(e) => set({ number: e.target.value })} />
            </Field>
            <Field label="Name">
              <Input value={form.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <Field label="Section">
              <Select value={form.sectionId ?? ""} onChange={(e) => set({ sectionId: e.target.value || null })}>
                <option value="">None</option>
                {state.sections.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Status">
              <Select value={form.status} onChange={(e) => set({ status: e.target.value as Activity["status"] })}>
                <option value="draft">Hidden, does not count yet</option>
                <option value="open">Open for marking</option>
                <option value="locked">Locked, only admins can change marks</option>
              </Select>
            </Field>
          </div>
          <MoreOptions label="Instructions, times, place and who takes part" used={!!(form.instructions || form.opens || form.closes || form.location || form.divisionIds?.length)}>
          <div className="cols">
            <Field label="Opens">
              <Input type="time" value={form.opens ?? ""} onChange={(e) => set({ opens: e.target.value || undefined })} />
            </Field>
            <Field label="Closes">
              <Input type="time" value={form.closes ?? ""} onChange={(e) => set({ closes: e.target.value || undefined })} />
            </Field>
            <Field label="Place">
              <Input value={form.location ?? ""} onChange={(e) => set({ location: e.target.value || undefined })} />
            </Field>
          </div>
          <Field label="Instructions for judges">
            <Textarea value={form.instructions ?? ""} onChange={(e) => set({ instructions: e.target.value || undefined })} />
          </Field>
          {state.divisions.length ? (
            <div className="field">
              <span className="field-label">Who takes part</span>
              <div className="row" style={{ gap: "0 var(--s5)" }}>
                {state.divisions.map((d) => {
                  const ids = form.divisionIds?.length ? form.divisionIds : state.divisions.map((x) => x.id);
                  return (
                    <Check
                      key={d.id}
                      label={d.name}
                      checked={ids.includes(d.id)}
                      onChange={(on) => {
                        const next = on ? [...ids, d.id] : ids.filter((x) => x !== d.id);
                        if (next.length) set({ divisionIds: next.length === state.divisions.length ? [] : next });
                      }}
                    />
                  );
                })}
              </div>
            </div>
          ) : null}
          </MoreOptions>
        </Section>

        <Section
          title="How it is marked"
          wide
          actions={
            <span className="total">
              {num(max)} <small>marks</small>
            </span>
          }
        >
          {marked ? <Notice>This activity already has marks. They are kept, and standings follow your changes.</Notice> : null}
          <div style={{ maxWidth: "26rem" }}>
            <Field label="Type">
              <Select value={s.kind} onChange={(e) => set({ scoring: e.target.value === stored.scoring.kind ? stored.scoring : START[e.target.value as Scoring["kind"]] })}>
                <option value="criteria">Mark sheet with criteria</option>
                <option value="measure">Time, distance or count, turned into points</option>
                <option value="placing">Finishing places</option>
                <option value="tournament">Tournament with matches</option>
              </Select>
            </Field>
          </div>
          {s.kind === "criteria" ? <CriteriaEditor criteria={s.criteria} onChange={(criteria) => set({ scoring: { ...s, criteria } })} /> : null}
          {s.kind === "measure" ? <MeasureEditor s={s} onChange={(scoring) => set({ scoring })} /> : null}
          {s.kind === "placing" ? <PlacesEditor award={s.award} onChange={(award) => set({ scoring: { ...s, award } })} /> : null}
          {s.kind === "tournament" ? (
            <>
              <div className="cols">
                {(["win", "draw", "loss"] as const).map((k) => (
                  <Field key={k} label={`Points for a ${k}`}>
                    <NumberInput value={s[k]} empty={0} onChange={(v) => set({ scoring: { ...s, [k]: v ?? 0 } })} />
                  </Field>
                ))}
                <Field label="Out of" hint="Leave empty to work it out from the matches.">
                  <NumberInput value={s.max ?? null} onChange={(v) => set({ scoring: { ...s, max: v ?? undefined } })} />
                </Field>
              </div>
              <NumberList label="Bonus for finishing 1st, 2nd, 3rd…" hint="Added once every match has a result." value={s.table} onChange={(table) => set({ scoring: { ...s, table } })} />
            </>
          ) : null}
        </Section>

        <Section title="How it counts" hint={`Worth ${num(form.worth ?? max)} points at full marks.`}>
          <MoreOptions label="Worth, rounding and panels of judges" used={form.worth != null || !!form.panel || (form.round ?? "none") !== "none" || form.rankWithin === "division"}>
          <div className="cols">
            <Field label="Worth" hint={`Points at full marks. Empty means ${num(max)}, the same as the sheet.`}>
              <NumberInput value={form.worth ?? null} onChange={(worth) => set({ worth })} />
            </Field>
            <Field label="Round the points">
              <Select value={form.round ?? "none"} onChange={(e) => set({ round: e.target.value as Activity["round"] })}>
                <option value="none">Not at all</option>
                <option value="nearest">To the nearest whole</option>
                <option value="up">Up</option>
                <option value="down">Down</option>
              </Select>
            </Field>
            {s.kind !== "criteria" && state.divisions.length ? (
              <Field label="Places are worked out">
                <Select value={form.rankWithin ?? "all"} onChange={(e) => set({ rankWithin: e.target.value as Activity["rankWithin"] })}>
                  <option value="all">Among all teams</option>
                  <option value="division">Separately in each division</option>
                </Select>
              </Field>
            ) : null}
          </div>
          {s.kind !== "tournament" ? <Check label="Several judges mark the same team and the average counts" checked={!!form.panel} onChange={(panel) => set({ panel })} /> : null}
          </MoreOptions>
        </Section>
      </div>
      {removing ? (
        <Confirm title={`Remove ${stored.name}?`} action="Remove activity" danger onClose={() => setRemoving(false)} onConfirm={() => void task.run(() => client.put("activity", id, null)).then((ok) => ok && go("/setup/activities"))}>
          {marked ? <Notice kind="warn">This activity has marks. They will no longer count. Setting its status to hidden does the same and is easier to undo.</Notice> : <p>Nothing has been marked here yet.</p>}
        </Confirm>
      ) : null}
    </>
  );
}

function CriteriaEditor({ criteria, onChange }: { criteria: Criterion[]; onChange: (c: Criterion[]) => void }) {
  // Hints and half marks are for a few criteria only.
  const [shown, setShown] = useState<ReadonlySet<Id>>(() => new Set(criteria.filter((c) => c.hint || (c.step ?? 1) !== 1).map((c) => c.id)));
  const update = (i: number, c: Partial<Criterion>) => onChange(criteria.map((x, j) => (j === i ? { ...x, ...c } : x)));
  const move = (i: number, by: number) => {
    const next = [...criteria];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    onChange(next);
  };
  // Ids are never reused: a mark for a removed criterion must not turn up under a new one.
  const freshId = () => `c${Math.max(0, ...criteria.map((c) => Number(/^c(\d+)/.exec(c.id)?.[1] ?? 0))) + 1}x${Math.random().toString(36).slice(2, 5)}`;
  const kind = (i: number, k: CriterionKind) => {
    const c = criteria[i]!;
    update(i, { kind: k, each: k === "count" || k === "deduct" ? (c.each ?? 1) : undefined, options: k === "choice" ? (c.options ?? [{ label: "Good", points: c.max }, { label: "Poor", points: 0 }]) : undefined });
  };
  return (
    <div className="crits">
      {criteria.length ? (
        <div className="crits-head" aria-hidden>
          <span />
          <span>What is judged</span>
          <span>Type</span>
          <span>Marks</span>
        </div>
      ) : null}
      {criteria.map((c, i) => (
        <div key={c.id} className="crit">
          <span className="ref" aria-hidden>
            {i + 1}
          </span>
          <div className="crit-name">
            <Input aria-label="Criterion" placeholder="What is judged" value={c.name} onChange={(e) => update(i, { name: e.target.value })} />
          </div>
          <div className="crit-kind">
            <Select aria-label={`Type of ${c.name}`} value={c.kind} onChange={(e) => kind(i, e.target.value as CriterionKind)}>
              {Object.entries(KINDS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
          <div className="crit-max">
            <NumberInput aria-label={`Marks for ${c.name}`} value={c.max} empty={0} disabled={c.kind === "choice"} onChange={(v) => update(i, { max: Math.max(0, v ?? 0) })} />
          </div>
          <span className="crit-act btn-group">
            <IconButton icon="sliders" label={`More for ${c.name || "this criterion"}`} aria-expanded={shown.has(c.id)} onClick={() => setShown(new Set(shown.has(c.id) ? [...shown].filter((x) => x !== c.id) : [...shown, c.id]))} />
            <IconButton icon="up" label={`Move ${c.name} up`} disabled={i === 0} onClick={() => move(i, -1)} />
            <IconButton icon="down" label={`Move ${c.name} down`} disabled={i === criteria.length - 1} onClick={() => move(i, 1)} />
            <IconButton icon="close" label={`Remove ${c.name}`} onClick={() => onChange(criteria.filter((_, j) => j !== i))} />
          </span>
          {c.kind === "count" || c.kind === "deduct" ? (
            <label className="crit-more">
              {c.kind === "count" ? "Points for each" : "Lost for each fault"}
              <NumberInput value={c.each ?? 1} onChange={(v) => v && v > 0 && update(i, { each: v })} />
            </label>
          ) : null}
          {c.kind === "points" && shown.has(c.id) ? (
            <label className="crit-more">
              In steps of
              <Select value={c.step ?? 1} onChange={(e) => update(i, { step: Number(e.target.value) === 1 ? undefined : Number(e.target.value) })}>
                <option value={1}>1</option>
                <option value={0.5}>½</option>
                <option value={0.25}>¼</option>
              </Select>
            </label>
          ) : null}
          {shown.has(c.id) ? (
            <div className="crit-hint">
              <Input className="input input-quiet" aria-label={`Hint for ${c.name}`} placeholder="Hint for the judge (optional)" value={c.hint ?? ""} onChange={(e) => update(i, { hint: e.target.value || undefined })} />
            </div>
          ) : null}
          {c.kind === "choice" ? <OptionsEditor options={c.options ?? []} onChange={(options) => update(i, { options, max: Math.max(0, ...options.map((o) => o.points)) })} /> : null}
        </div>
      ))}
      <div className="crits-foot">
        <Button icon="plus" onClick={() => onChange([...criteria, { id: freshId(), name: "", kind: "points", max: 5 }])}>Add a criterion</Button>
      </div>
    </div>
  );
}

function OptionsEditor({ options, onChange }: { options: { label: string; points: number }[]; onChange: (o: { label: string; points: number }[]) => void }) {
  return (
    <div className="crit-opts levels">
      {options.map((o, i) => (
        <div key={i} className="level">
          <Input aria-label="Level" value={o.label} onChange={(e) => onChange(options.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
          <NumberInput aria-label={`Points for ${o.label}`} value={o.points} empty={0} onChange={(v) => onChange(options.map((x, j) => (j === i ? { ...x, points: v ?? 0 } : x)))} />
          <IconButton icon="close" label={`Remove ${o.label}`} onClick={() => onChange(options.filter((_, j) => j !== i))} />
        </div>
      ))}
      <div>
        <Button className="btn-small" onClick={() => onChange([...options, { label: "", points: 0 }])}>
          Add a level
        </Button>
      </div>
    </div>
  );
}

function MeasureEditor({ s, onChange }: { s: Extract<Scoring, { kind: "measure" }>; onChange: (s: Scoring) => void }) {
  const set = (c: Partial<typeof s>) => onChange({ ...s, ...c });
  const awards: Record<Award["kind"], Award> = {
    places: { kind: "places", table: [10, 8, 6, 5, 4], finished: 2, attempted: 1 },
    bands: { kind: "bands", bands: [{ limit: 60, points: 10 }], beyond: 0 },
    linear: { kind: "linear", max: 10, min: 0 },
    raw: { kind: "raw", factor: 1, max: 10 },
  };
  const a = s.award;
  return (
    <>
      <div className="cols">
        <Field label="What is measured">
          <Select value={s.unit} onChange={(e) => set({ unit: e.target.value as "time" | "number", ...(e.target.value === "time" ? { better: "low", unitLabel: undefined } : {}) })}>
            <option value="time">A time</option>
            <option value="number">A distance or number</option>
          </Select>
        </Field>
        {s.unit === "number" ? (
          <Field label="Unit">
            <Input value={s.unitLabel ?? ""} placeholder="m" onChange={(e) => set({ unitLabel: e.target.value || undefined })} />
          </Field>
        ) : null}
        <Field label="Best is">
          <Select value={s.better} onChange={(e) => set({ better: e.target.value as "high" | "low" })}>
            <option value="low">{s.unit === "time" ? "Fastest" : "Lowest"}</option>
            <option value="high">{s.unit === "time" ? "Slowest" : "Highest"}</option>
          </Select>
        </Field>
        <Field label="Attempts">
          <NumberInput value={s.attempts} onChange={(v) => v && v >= 1 && v <= 20 && set({ attempts: Math.floor(v) })} />
        </Field>
        {s.attempts > 1 ? (
          <Field label="Which counts">
            <Select value={s.take} onChange={(e) => set({ take: e.target.value as typeof s.take })}>
              <option value="best">The best attempt</option>
              <option value="sum">All added up</option>
              <option value="average">The average</option>
            </Select>
          </Field>
        ) : null}
      </div>
      <div style={{ maxWidth: "26rem" }}>
        <Field label="Turned into points">
          <Select value={a.kind} onChange={(e) => set({ award: awards[e.target.value as Award["kind"]] })}>
            <option value="places">By place: 1st, 2nd, 3rd…</option>
            <option value="bands">By band: under 5 minutes, under 10…</option>
            <option value="linear">In proportion between best and worst</option>
            <option value="raw">Points for each unit</option>
          </Select>
        </Field>
      </div>
      {a.kind === "places" ? <PlacesEditor award={a} onChange={(award) => set({ award })} /> : null}
      {a.kind === "linear" || a.kind === "raw" ? (
        <div className="cols">
          {a.kind === "raw" ? (
            <Field label="Points for each unit">
              <NumberInput value={a.factor} empty={0} onChange={(v) => set({ award: { ...a, factor: v ?? 0 } })} />
            </Field>
          ) : (
            <Field label="Points for the worst">
              <NumberInput value={a.min} empty={0} onChange={(v) => set({ award: { ...a, min: v ?? 0 } })} />
            </Field>
          )}
          <Field label={a.kind === "raw" ? "At most" : "Points for the best"}>
            <NumberInput value={a.max} empty={0} onChange={(v) => set({ award: { ...a, max: v ?? 0 } })} />
          </Field>
        </div>
      ) : null}
      {a.kind === "bands" ? (
        <div className="stack-s">
          {a.bands.map((b, i) => (
            <div key={i} className="row">
              {s.better === "low" ? "Up to" : "At least"}
              <span style={{ width: "7rem" }}>
                <NumberInput aria-label="Limit" value={b.limit} empty={0} onChange={(v) => set({ award: { ...a, bands: a.bands.map((x, j) => (j === i ? { ...x, limit: v ?? 0 } : x)) } })} />
              </span>
              {s.unit === "time" ? "seconds" : (s.unitLabel ?? "")} earns
              <span style={{ width: "5rem" }}>
                <NumberInput aria-label="Points" value={b.points} empty={0} onChange={(v) => set({ award: { ...a, bands: a.bands.map((x, j) => (j === i ? { ...x, points: v ?? 0 } : x)) } })} />
              </span>
              <IconButton icon="close" label="Remove band" onClick={() => set({ award: { ...a, bands: a.bands.filter((_, j) => j !== i) } })} />
            </div>
          ))}
          <div className="row">
            Anything else earns
            <span style={{ width: "5rem" }}>
              <NumberInput aria-label="Points otherwise" value={a.beyond} empty={0} onChange={(v) => set({ award: { ...a, beyond: v ?? 0 } })} />
            </span>
            <Button className="btn-small" onClick={() => set({ award: { ...a, bands: [...a.bands, { limit: 0, points: 0 }] } })}>
              Add a band
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}

type Places = Extract<Award, { kind: "places" }>;

function PlacesEditor({ award, onChange }: { award: Places; onChange: (a: Places) => void }) {
  return (
    <>
      <NumberList label="Points for 1st, 2nd, 3rd…" hint="Teams that tie get the same points." value={award.table} onChange={(table) => onChange({ ...award, table })} />
      <div className="cols">
        <Field label="Everyone else who finished">
          <NumberInput value={award.finished} empty={0} onChange={(v) => onChange({ ...award, finished: v ?? 0 })} />
        </Field>
        <Field label="Took part but did not finish">
          <NumberInput value={award.attempted} empty={0} onChange={(v) => onChange({ ...award, attempted: v ?? 0 })} />
        </Field>
      </div>
    </>
  );
}

function NumberList({ label, hint, value, onChange }: { label: string; hint: string; value: number[]; onChange: (v: number[]) => void }) {
  const [text, setText] = useState(value.join(", "));
  const parts = text.split(/[,;\s]+/).filter(Boolean);
  const bad = parts.some((p) => !Number.isFinite(Number(p)));
  return (
    <Field label={label} hint={hint} error={bad ? "Type numbers with commas between them, like 10, 8, 6" : null}>
      <Input
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const next = e.target.value.split(/[,;\s]+/).filter(Boolean).map(Number);
          if (next.every(Number.isFinite)) onChange(next);
        }}
      />
    </Field>
  );
}
