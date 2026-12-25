import {
  activityMax,
  CONFIG_ENTITIES,
  freeColour,
  parseOutline,
  randomId,
  SECTION_COLOURS,
  SECTION_ICONS,
  sectionColour,
  sectionIcon,
  type Activity,
  type CompSettings,
  type Division,
  type Entity,
  type Id,
  type Section as SectionData,
  type Team,
  type Template,
  type TemplateCard,
  type Trophy,
  type TrophySource,
  type WithId,
} from "@trophybase/core";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, Route, Switch, useLocation } from "wouter";
import { ago, describeScoring, download, num, plural } from "../lib/format.ts";
import { useClient, useComp, useTask } from "../lib/hooks.ts";
import { kindIcon, SectionMark, toned, TrophyMark } from "../icons.tsx";
import { Button, Check, Confirm, Dialog, Empty, Field, Fold, Icon, IconButton, Input, MoreOptions, Notice, NumberInput, PageHead, Problem, Section, Select, TeamNumber, Textarea, type IconName } from "../ui.tsx";
import { ActivityEditor } from "./activity-editor.tsx";
import { sourceName, sourceSection } from "./results.tsx";

const TABS = [
  ["", "Details", "details"],
  ["/teams", "Teams", "teams"],
  ["/activities", "Activities", "activities"],
  ["/trophies", "Trophies", "trophy"],
] as const;

export function SetupPage() {
  const [path] = useLocation();
  const section = path.replace(/^\/setup/, "").replace(/\/$/, "");
  return (
    <main className="page">
      <nav className="tabs" aria-label="Set up">
        {TABS.map(([to, label, icon]) => (
          <Link key={to} href={`/setup${to}`} className="tab" aria-selected={to ? section.startsWith(to) : !section}>
            <Icon name={icon} />
            {label}
          </Link>
        ))}
      </nav>
      {section === "" ? <Steps /> : null}
      <Switch>
        <Route path="/setup" component={Details} />
        <Route path="/setup/teams" component={Teams} />
        <Route path="/setup/activities" component={Activities} />
        <Route path="/setup/activities/:id">{(p) => <ActivityEditor key={p.id} id={p.id} />}</Route>
        <Route path="/setup/trophies" component={Trophies} />
        <Route path="/setup/template" component={ShareTemplate} />
      </Switch>
    </main>
  );
}

/** Drop the id that screens add, before storing. */
const strip = <T extends { id: Id }>({ id: _, ...rest }: T) => rest;

/** What a new competition still needs, in order. Gone once the marks come in. */
function Steps() {
  const state = useComp();
  if (state.scores.size || state.sheets.size || state.matches.size) return null;
  const judges = state.members.filter((m) => m.active).length - 1;
  const steps: { to: string; icon: IconName; title: string; text: string; done: boolean; optional?: boolean }[] = [
    { to: "/setup/activities", icon: "activities", title: "Activities", text: state.activities.length ? `${state.activities.length} ready to mark` : "What do teams earn marks for?", done: state.activities.length > 0 },
    { to: "/setup/teams", icon: "teams", title: "Teams", text: state.teams.length ? `${state.teams.length} entered` : "Who takes part?", done: state.teams.length > 0 },
    { to: "/score", icon: "score", title: "Start scoring", text: "Type in marks right here", done: false },
    { to: "/people", icon: "phone", title: "Judges on phones", text: judges > 0 ? plural(judges, "person", "people") + " added" : "Optional. Paper works too", done: judges > 0, optional: true },
  ];
  const next = steps.find((s) => !s.done && !s.optional);
  return (
    <ol className="steps" aria-label="Getting started">
      {steps.map((s) => (
        <li key={s.to} className={s.done ? "is-done" : s === next ? "is-next" : ""}>
          <Link href={s.to}>
            <Icon name={s.done ? "good" : s.icon} />
            <span>
              <strong>{s.title}</strong>
              <span>{s.text}</span>
            </span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

function Details() {
  const { settings } = useComp();
  const client = useClient();
  const state = useComp();
  const [form, setForm] = useState<CompSettings>(settings);
  const task = useTask();
  const set = (c: Partial<CompSettings>) => setForm({ ...form, ...c });
  const changed = JSON.stringify(form) !== JSON.stringify(settings);
  const text = (k: "name" | "theme" | "venue" | "footnote") => ({ value: form[k] ?? "", onChange: (e: { target: { value: string } }) => set({ [k]: e.target.value }) });
  return (
    <>
      <form
        className="sections"
        onSubmit={(e) => {
          e.preventDefault();
          void task.run(() => client.put("comp", "main", form));
        }}
      >
        <Section title="About the competition">
          <div className="cols">
            <Field label="Name">
              <Input required {...text("name")} />
            </Field>
            <Field label="Venue">
              <Input {...text("venue")} />
            </Field>
          </div>
          <div className="cols">
            <Field label="First day">
              <Input type="date" value={form.startDate ?? ""} onChange={(e) => set({ startDate: e.target.value })} />
            </Field>
            <Field label="Last day">
              <Input type="date" value={form.endDate ?? ""} onChange={(e) => set({ endDate: e.target.value })} />
            </Field>
          </div>
          <MoreOptions label="Theme, colour and footnote" used={!!(form.theme || form.footnote || form.accent)}>
            <div className="cols">
              <Field label="Theme">
                <Input placeholder="Heroes of Mythology" {...text("theme")} />
              </Field>
              <Field label="Colour">
                <Input type="color" value={form.accent ?? "#cc99ff"} onChange={(e) => set({ accent: e.target.value })} />
              </Field>
            </div>
            <Field label="Footnote on printed sheets and results">
              <Input {...text("footnote")} />
            </Field>
          </MoreOptions>
        </Section>
        <Section title="Rules" hint={`Ties: ${form.ties === "standard" ? "1st, 1st, 3rd" : "1st, 1st, 2nd"}. ${form.decimals ? plural(form.decimals, "decimal") : "Whole points"}.`}>
          <MoreOptions label="Ties, decimals and who sees what" used={form.ties !== "standard" || form.judgesSeeResults}>
          <div className="cols">
            <Field label="After a tie for 1st, the next team is" hint={form.ties === "standard" ? "1st, 1st, 3rd" : "1st, 1st, 2nd"}>
              <Select value={form.ties} onChange={(e) => set({ ties: e.target.value as CompSettings["ties"] })}>
                <option value="standard">3rd</option>
                <option value="dense">2nd</option>
              </Select>
            </Field>
            <Field label="Decimals in totals">
              <Select value={form.decimals} onChange={(e) => set({ decimals: Number(e.target.value) as CompSettings["decimals"] })}>
                <option value={0}>None</option>
                <option value={1}>1</option>
                <option value={2}>2</option>
              </Select>
            </Field>
          </div>
          <Check label="Judges can see all marks and standings" hint="Otherwise judges and department heads only see their own activities." checked={form.judgesSeeResults} onChange={(judgesSeeResults) => set({ judgesSeeResults })} />
          </MoreOptions>
          <Check label="Freeze marks" hint="Judges, department heads and scorers can no longer change anything. Admins still can." checked={form.frozen} onChange={(frozen) => set({ frozen })} />
          <Problem>{task.error}</Problem>
        </Section>
        <div className="section-foot">
          <Button kind="main" icon={changed ? "save" : "check"} type="submit" disabled={!changed || task.busy}>
            {changed ? "Save" : "Saved"}
          </Button>
        </div>
      </form>
      <div className="sections">
        <Names title="Sections" entity="section" items={state.sections} hint="Groups of activities, such as Bases or STAs. Click a sign to change its colour and icon: they are shown wherever that section is." />
      </div>
      <div className="folds">
        <Fold icon="divisions" title="Divisions" status={state.divisions.length ? state.divisions.map((d) => d.name).join(", ") : "Not used. Every team competes together"}>
          <Names entity="division" items={state.divisions} extra="eligibility" extraLabel="Who may enter" title="" hint="For teams that compete apart, such as Senior and Junior." />
        </Fold>
        <Link className="panel fold-link" href="/setup/template">
          <Icon name="template" />
          <span>
            <strong>Share as a template</strong>
            <span>Use these activities and trophies again next year</span>
          </span>
          <Icon name="right" />
        </Link>
      </div>
    </>
  );
}

function Names({ title, hint, entity, items, extra, extraLabel }: { title: string; hint: string; entity: "division" | "section"; items: WithId<Division | SectionData>[]; extra?: "eligibility"; extraLabel?: string }) {
  const client = useClient();
  const [name, setName] = useState("");
  const [styling, setStyling] = useState<Id | null>(null);
  const isSection = entity === "section";
  // Until somebody chooses a colour it follows from the order, so moving or adding must not change it.
  const settled = (item: WithId<Division | SectionData>) => (isSection ? { ...strip(item), colour: sectionColour(item as SectionData) } : strip(item));
  const save = (id: Id, item: Division | SectionData) => void client.put(entity, id, item).catch(() => {});
  const swap = (i: number, j: number) => {
    const [a, b] = [items[i]!, items[j]!];
    void client
      .putAll([
        { entity, key: a.id, data: { ...settled(a), order: j + 1 } },
        { entity, key: b.id, data: { ...settled(b), order: i + 1 } },
      ])
      .catch(() => {});
  };
  const wrap = (children: ReactNode) =>
    title ? (
      <Section title={title} hint={hint}>
        {children}
      </Section>
    ) : (
      <>
        <p className="soft">{hint}</p>
        {children}
      </>
    );
  return wrap(
    <>
      {items.map((item, i) => (
        <div key={item.id} className="stack-s">
        <div className="row row-tight">
          {isSection ? (
            <button type="button" className="mark-button" aria-expanded={styling === item.id} aria-label={`Colour and icon of ${item.name}`} onClick={() => setStyling(styling === item.id ? null : item.id)}>
              <SectionMark section={item as SectionData} />
            </button>
          ) : null}
          <div className="grow">
            <Input aria-label="Name" defaultValue={item.name} onBlur={(e) => e.target.value.trim() && e.target.value !== item.name && void client.update(entity, item.id, { name: e.target.value.trim() }, strip(item)).catch(() => {})} />
          </div>
          {extra ? (
            <div className="grow">
              <Input aria-label={extraLabel} placeholder={extraLabel} defaultValue={(item as Division)[extra] ?? ""} onBlur={(e) => e.target.value !== ((item as Division)[extra] ?? "") && void client.update(entity, item.id, { [extra]: e.target.value }, strip(item)).catch(() => {})} />
            </div>
          ) : null}
          <span className="btn-group">
            <IconButton icon="up" label={`Move ${item.name} up`} disabled={i === 0} onClick={() => swap(i, i - 1)} />
            <IconButton icon="down" label={`Move ${item.name} down`} disabled={i === items.length - 1} onClick={() => swap(i, i + 1)} />
            <IconButton icon="remove" label={`Remove ${item.name}`} onClick={() => void client.put(entity, item.id, null).catch(() => {})} />
          </span>
        </div>
        {styling === item.id ? <Look section={item as SectionData} onChange={(look) => save(item.id, { ...settled(item), ...look })} /> : null}
        </div>
      ))}
      <form
        className="row row-tight"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          save(randomId(), { name: name.trim(), order: Math.max(0, ...items.map((x) => x.order)) + 1, ...(isSection ? { colour: freeColour(items as SectionData[]) } : {}) });
          setName("");
        }}
      >
        <div className="grow">
          <Input aria-label={`New ${entity}`} placeholder={`New ${entity}`} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button icon="plus" type="submit" disabled={!name.trim()}>
          Add
        </Button>
      </form>
    </>,
  );
}

function Look({ section, onChange }: { section: SectionData; onChange: (look: Pick<SectionData, "colour" | "icon">) => void }) {
  return (
    <div className="panel stack-s">
      <div className="swatches" role="group" aria-label={`Colour of ${section.name}`}>
        {SECTION_COLOURS.map((c) => (
          <button key={c} type="button" className="swatch swatch-colour" data-tone={c} aria-label={c} title={c} aria-pressed={sectionColour(section) === c} onClick={() => onChange({ colour: c })}>
            {sectionColour(section) === c ? <Icon name="check" /> : null}
          </button>
        ))}
      </div>
      <div className="swatches" role="group" aria-label={`Icon of ${section.name}`} {...toned(section)}>
        {SECTION_ICONS.map((i) => (
          <button key={i} type="button" className="swatch" aria-label={i} title={i} aria-pressed={sectionIcon(section) === i} onClick={() => onChange({ icon: i })}>
            <Icon name={i} />
          </button>
        ))}
      </div>
    </div>
  );
}

function Teams() {
  const state = useComp();
  const client = useClient();
  const [editing, setEditing] = useState<WithId<Team> | null>(null);
  const [pasting, setPasting] = useState(false);
  const next = String(Math.max(0, ...state.teams.map((t) => parseInt(t.number, 10) || 0)) + 1);
  const divisions = new Map(state.divisions.map((d) => [d.id, d.name]));
  const doubled = state.teams.filter((t, i) => state.teams.some((o, j) => j !== i && o.number === t.number));
  return (
    <>
      <PageHead
        title={plural(state.teams.length, "team")}
        actions={
          <>
            <Button icon="paste" onClick={() => setPasting(true)}>Paste from a spreadsheet</Button>
            <Button kind="main" icon="plus" onClick={() => setEditing({ id: randomId(), number: next, name: "", status: "active", divisionId: state.divisions[0]?.id ?? null })}>
              Add a team
            </Button>
          </>
        }
      />
      {doubled.length ? <Notice kind="warn">Team number {[...new Set(doubled.map((t) => t.number))].join(", ")} is used more than once.</Notice> : null}
      {state.teams.length ? (
        <ul className="list list-wide">
          {state.teams.map((t) => (
            <li key={t.id}>
              <button type="button" className="item" onClick={() => setEditing(t)}>
                <TeamNumber n={t.number} />
                <span className="item-main">
                  <strong>{t.name}</strong>
                  <span>{[t.group, divisions.get(t.divisionId ?? ""), t.site && `Site ${t.site}`, t.pool && `Pool ${t.pool}`].filter(Boolean).join(" · ")}</span>
                </span>
                {t.status === "withdrawn" ? <span className="tag tag-warn">Withdrawn</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty icon="teams" title="No teams yet">Add them one by one, or paste the entry list.</Empty>
      )}
      {editing ? <TeamDialog team={editing} isNew={!state.teams.some((t) => t.id === editing.id)} onClose={() => setEditing(null)} /> : null}
      {pasting ? <PasteTeams onClose={() => setPasting(false)} onAdd={(teams) => client.putAll(teams.map((t) => ({ entity: "team", key: randomId(), data: t })))} /> : null}
    </>
  );
}

function TeamDialog({ team, isNew, onClose }: { team: WithId<Team>; isNew: boolean; onClose: () => void }) {
  const state = useComp();
  const client = useClient();
  const [form, setForm] = useState<Team>(strip(team));
  const [removing, setRemoving] = useState(false);
  const task = useTask();
  const set = (c: Partial<Team>) => setForm({ ...form, ...c });
  const text = (k: "number" | "name" | "group" | "site" | "pool") => ({ value: form[k] ?? "", onChange: (e: { target: { value: string } }) => set({ [k]: e.target.value }) });
  const marks = [...state.scores.keys(), ...state.sheets.keys()].filter((k) => k.endsWith(`/${team.id}`)).length;
  if (removing) {
    return (
      <Confirm title={`Remove ${team.name}?`} action="Remove team" danger error={task.error} onClose={() => setRemoving(false)} onConfirm={() => void task.run(() => client.put("team", team.id, null)).then((ok) => ok && onClose())}>
        {marks ? <Notice kind="warn">This team already has marks. Marking it as withdrawn keeps them visible instead.</Notice> : <p>This team has no marks yet.</p>}
      </Confirm>
    );
  }
  return (
    <Dialog
      title={isNew ? "New team" : `Team ${team.number}`}
      onClose={onClose}
      actions={
        <>
          {!isNew ? (
            <Button kind="danger" onClick={() => setRemoving(true)}>
              Remove
            </Button>
          ) : null}
          <Button kind="main" disabled={task.busy || !form.name.trim() || !form.number.trim()} onClick={() => void task.run(() => client.put("team", team.id, { ...form, number: form.number.trim(), name: form.name.trim() })).then((ok) => ok && onClose())}>
            Save
          </Button>
        </>
      }
    >
      <div className="cols">
        <Field label="Number">
          <Input autoFocus={isNew} {...text("number")} />
        </Field>
        <Field label="Team name">
          <Input {...text("name")} />
        </Field>
        {state.divisions.length ? (
          <Field label="Division">
            <Select value={form.divisionId ?? ""} onChange={(e) => set({ divisionId: e.target.value || null })}>
              <option value="">None</option>
              {state.divisions.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
      </div>
      <MoreOptions label="Group, campsite, pool or withdrawn" used={!!(team.group || team.site || team.pool || team.status === "withdrawn")}>
      <div className="cols">
        <Field label="Group or troop" hint="Teams from one group are kept apart in pools.">
          <Input {...text("group")} />
        </Field>
        <Field label="Campsite">
          <Input {...text("site")} />
        </Field>
        <Field label="Pool">
          <Input {...text("pool")} />
        </Field>
      </div>
      <Check label="Withdrawn" hint="Keeps their marks but leaves them out of the standings." checked={form.status === "withdrawn"} onChange={(w) => set({ status: w ? "withdrawn" : "active" })} />
      </MoreOptions>
      <Problem>{task.error}</Problem>
    </Dialog>
  );
}

const TEAM_COLUMNS: [keyof Team, RegExp][] = [
  ["number", /^(#|no\.?|nr\.?|num(ber)?|team\s*(#|no\.?|num(ber)?))$/i],
  ["name", /^(team|name|team\s*name|patrol)$/i],
  ["group", /^(group|troop|scout\s*group|crew)$/i],
  ["divisionId", /^(division|category|age\s*group|class)$/i],
  ["site", /^(site|camp\s*site|site\s*(no\.?|number))$/i],
  ["pool", /^pool$/i],
];

function PasteTeams({ onClose, onAdd }: { onClose: () => void; onAdd: (t: Team[]) => Promise<void> }) {
  const state = useComp();
  const [text, setText] = useState("");
  const task = useTask();
  const teams = useMemo(() => {
    const rows = text
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .map((l) => (l.includes("\t") ? l.split("\t") : l.split(/[,;]/)).map((c) => c.trim()));
    if (!rows.length) return [];
    const header = rows[0]!.map((c) => TEAM_COLUMNS.find(([, re]) => re.test(c))?.[0]);
    const known = header.filter(Boolean).length >= 2 || (header.length === 1 && header[0]);
    const numbered = /^\d+$/.test(rows[0]![0]!);
    const columns: (keyof Team | undefined)[] = known ? header : numbered ? ["number", "name", "group", "divisionId", "site"] : ["name", "group", "divisionId", "site"];
    const first = Math.max(0, ...state.teams.map((t) => parseInt(t.number, 10) || 0));
    return rows.slice(known ? 1 : 0).flatMap((cells, i): Team[] => {
      const t: Record<string, string> = {};
      columns.forEach((c, j) => c && cells[j] && (t[c] = cells[j]!));
      if (!t.name) return [];
      const division = state.divisions.find((d) => t.divisionId && d.name.toLowerCase().startsWith(t.divisionId.toLowerCase()));
      return [{ number: t.number ?? String(first + i + 1), name: t.name, group: t.group, site: t.site, pool: t.pool, divisionId: division?.id ?? null, status: "active" }];
    });
  }, [text, state]);
  const noDivision = state.divisions.length ? teams.filter((t) => !t.divisionId).length : 0;
  return (
    <Dialog
      title="Paste teams"
      wide
      onClose={onClose}
      actions={
        <Button kind="main" disabled={!teams.length || task.busy} onClick={() => void task.run(() => onAdd(teams)).then((ok) => ok && onClose())}>
          Add {plural(teams.length, "team")}
        </Button>
      }
    >
      <p className="soft">Copy the rows in Excel or Google Sheets and paste them here. A heading row with Number, Name, Group, Division, Site or Pool sets the columns; without one they are read as number, name, group, division, site.</p>
      <Textarea autoFocus rows={8} aria-label="Teams" placeholder={"1\t1st Bergvliet A\t1st Bergvliet\tSenior"} value={text} onChange={(e) => setText(e.target.value)} />
      {noDivision ? <Notice kind="warn">{plural(noDivision, "team has", "teams have")} no matching division. You can set it afterwards.</Notice> : null}
      {teams.length ? (
        <ul className="list list-wide" style={{ maxHeight: "16rem", overflow: "auto", flex: "none" }}>
          {teams.map((t, i) => (
            <li key={i} className="item item-still">
              <TeamNumber n={t.number} />
              <span className="item-main">
                <strong>{t.name}</strong>
                <span>{[t.group, state.divisions.find((d) => d.id === t.divisionId)?.name, t.site, t.pool].filter(Boolean).join(" · ")}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <Problem>{task.error}</Problem>
    </Dialog>
  );
}

function Activities() {
  const state = useComp();
  const client = useClient();
  const [, go] = useLocation();
  const [pasting, setPasting] = useState(false);
  const total = state.activities.filter((a) => a.status !== "draft").reduce((n, a) => n + (a.worth ?? activityMax(a, state.matches.get(a.id))), 0);
  const groups = [...state.sections, null].map((s) => ({ s, items: state.activities.filter((a) => (s ? a.sectionId === s.id : !state.sections.some((x) => x.id === a.sectionId))) })).filter((g) => g.items.length);
  const setStatus = (list: WithId<Activity>[], status: Activity["status"]) =>
    void client.putAll(list.filter((a) => a.status !== status).map((a) => ({ entity: "activity", key: a.id, data: { ...strip(a), status } }))).catch(() => {});
  const add = async () => {
    const id = randomId();
    const number = String(Math.max(0, ...state.activities.map((a) => parseInt(a.number, 10) || 0)) + 1);
    await client.put("activity", id, { number, name: "New activity", order: state.activities.length + 1, status: "draft", sectionId: state.activities.at(-1)?.sectionId ?? null, scoring: { kind: "criteria", criteria: [] } });
    go(`/setup/activities/${id}`);
  };
  return (
    <>
      <PageHead
        title={plural(state.activities.length, "activity", "activities")}
        actions={
          <>
            <Button icon="paste" onClick={() => setPasting(true)}>Paste mark sheets</Button>
            <Button kind="main" icon="plus" onClick={() => void add().catch(() => {})}>
              Add an activity
            </Button>
          </>
        }
      >
        {num(total)} points in all
      </PageHead>
      {!state.activities.length ? <Empty icon="activities" title="Nothing to mark yet">Add an activity, or paste mark sheets as text.</Empty> : null}
      {groups.map(({ s, items }) => {
        const open = items.filter((a) => a.status !== "draft");
        const locked = open.length > 0 && open.every((a) => a.status === "locked");
        return (
          <section key={s?.id ?? "none"} className="stack-s" {...toned(s)}>
            <div className="row between">
              <div className="with-mark">
                <SectionMark section={s} />
                <h2>{s?.name ?? "No section"}</h2>
              </div>
              {open.length ? (
                <Button kind="quiet" icon={locked ? "unlock" : "lock"} className="btn-small" onClick={() => setStatus(open, locked ? "open" : "locked")}>
                  {locked ? "Unlock all" : "Lock all"}
                </Button>
              ) : null}
            </div>
            <ul className="list list-wide">
              {items.map((a) => (
                <li key={a.id}>
                  <Link className="item" href={`/setup/activities/${a.id}`}>
                    <span className="ref">{a.number}.</span>{" "}
                    <span className="item-main">
                      <strong>{a.name}</strong>
                      <span>
                        <Icon name={kindIcon(a)} /> {describeScoring(a)}
                      </span>
                    </span>
                    {a.status === "draft" ? <span className="tag tag-warn">Hidden</span> : a.status === "locked" ? <span className="tag"><Icon name="lock" /> Locked</span> : null}
                    <span className="num ref">{num(a.worth ?? activityMax(a, state.matches.get(a.id)))}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {pasting ? <PasteActivities onClose={() => setPasting(false)} /> : null}
    </>
  );
}

const EXAMPLE = `## Construction
3. Raft frame @15:00
> One mark off for each loose lashing
Lashings tight: 15
Lifejackets present: 6 count
Fire extinguisher: 1 check
No faults: 10 deduct 2
Finished: choice On time=3, Within 5 minutes=2, Late=0`;

function PasteActivities({ onClose }: { onClose: () => void }) {
  const state = useComp();
  const client = useClient();
  const [text, setText] = useState("");
  const task = useTask();
  const outline = useMemo(() => parseOutline(text), [text]);
  const add = () =>
    task.run(async () => {
      const at = state.activities.length;
      // Headings with the name of an existing section join it.
      const known = new Map(outline.sections.map((s) => [s.id, state.sections.find((x) => x.name.toLowerCase() === s.name.toLowerCase())?.id ?? s.id]));
      await client.putAll([
        ...outline.sections.filter((s) => known.get(s.id) === s.id).map((s, i) => ({ entity: "section" as const, key: s.id, data: { name: s.name, order: state.sections.length + i + 1 } })),
        ...outline.activities.map((a) => ({ entity: "activity" as const, key: a.id, data: { ...strip(a), sectionId: a.sectionId ? known.get(a.sectionId)! : null, order: at + a.order } })),
      ]);
      onClose();
    });
  return (
    <Dialog
      title="Paste mark sheets"
      wide
      onClose={onClose}
      actions={
        <Button kind="main" disabled={!outline.activities.length || task.busy} onClick={() => void add()}>
          Add {plural(outline.activities.length, "activity", "activities")}
        </Button>
      }
    >
      <p className="soft">A numbered line starts an activity, and every "name: marks" line below it is a criterion. Lines like "Lashings (15)" from a Word document work too.</p>
      <details>
        <summary>Example with everything it understands</summary>
        <pre className="small">{EXAMPLE}</pre>
        <Button className="btn-small" onClick={() => setText(EXAMPLE)}>
          Try the example
        </Button>
      </details>
      <Textarea autoFocus rows={12} aria-label="Mark sheets" value={text} onChange={(e) => setText(e.target.value)} />
      {outline.problems.length ? (
        <Notice kind="warn">
          Skipped {plural(outline.problems.length, "line")} that could not be read: {outline.problems.slice(0, 4).map((p) => `line ${p.line} “${p.text.trim().slice(0, 40)}”`).join(", ")}
          {outline.problems.length > 4 ? "…" : ""}
        </Notice>
      ) : null}
      {outline.activities.length ? (
        <ul>
          {outline.activities.map((a) => (
            <li key={a.id}>
              {a.number}. {a.name}: {describeScoring(a)}, out of {num(activityMax(a))}
            </li>
          ))}
        </ul>
      ) : null}
      <Problem>{task.error}</Problem>
    </Dialog>
  );
}

function Trophies() {
  const state = useComp();
  const client = useClient();
  const [editing, setEditing] = useState<WithId<Trophy> | null>(null);
  const swap = (i: number, j: number) => {
    const list = [...state.trophies];
    [list[i], list[j]] = [list[j]!, list[i]!];
    void client.putAll(list.flatMap((t, n) => (t.order === n + 1 ? [] : [{ entity: "trophy" as const, key: t.id, data: { ...strip(t), order: n + 1 } }]))).catch(() => {});
  };
  return (
    <>
      <PageHead
        title={plural(state.trophies.length, "trophy", "trophies")}
        actions={
          <Button kind="main" icon="plus" onClick={() => setEditing({ id: randomId(), name: "", order: state.trophies.length + 1, mode: "sum", sources: [{ type: "all" }], penalties: true, places: 3 })}>
            Add a trophy
          </Button>
        }
      />
      <ul className="list list-wide">
        {state.trophies.map((t, i) => (
          <li key={t.id} className="row">
            <button type="button" className="item grow" onClick={() => setEditing(t)}>
              <TrophyMark state={state} trophy={t} />
              <span className="item-main">
                <strong>{t.name}</strong>
                <span>
                  {[state.divisions.find((d) => d.id === t.divisionId)?.name, t.sources.map((s) => sourceName(state, s) + (t.mode === "weighted" ? ` ${num(s.weight ?? 0)}%` : "")).join(", ")].filter(Boolean).join(" · ")}
                </span>
              </span>
              {t.overall ? <span className="tag">Overall</span> : null}
            </button>
            <span className="btn-group">
              <IconButton icon="up" label={`Move ${t.name} up`} disabled={i === 0} onClick={() => swap(i, i - 1)} />
              <IconButton icon="down" label={`Move ${t.name} down`} disabled={i === state.trophies.length - 1} onClick={() => swap(i, i + 1)} />
            </span>
          </li>
        ))}
      </ul>
      {editing ? <TrophyDialog trophy={editing} isNew={!state.trophies.some((t) => t.id === editing.id)} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

const keyOf = (s: TrophySource) => (s.type === "all" ? "all" : `${s.type}:${s.id}`);
const fromKey = (k: string): TrophySource => (k === "all" ? { type: "all" } : { type: k.split(":")[0] as "section" | "activity", id: k.split(":")[1] });

function TrophyDialog({ trophy, isNew, onClose }: { trophy: WithId<Trophy>; isNew: boolean; onClose: () => void }) {
  const state = useComp();
  const client = useClient();
  const [form, setForm] = useState<Trophy>(strip(trophy));
  const [removing, setRemoving] = useState(false);
  const task = useTask();
  const set = (c: Partial<Trophy>) => setForm({ ...form, ...c });
  const weights = form.sources.reduce((n, s) => n + (s.weight ?? 0), 0);
  const options = (used: TrophySource[]) => {
    const taken = new Set(used.map(keyOf));
    return (
      <>
        {!taken.has("all") ? <option value="all">Everything</option> : null}
        <optgroup label="Sections">
          {state.sections.filter((s) => !taken.has(`section:${s.id}`)).map((s) => (
              <option key={s.id} value={`section:${s.id}`}>
                {s.name}
              </option>
            ))}
        </optgroup>
        <optgroup label="Single activities">
          {state.activities.filter((a) => !taken.has(`activity:${a.id}`)).map((a) => (
              <option key={a.id} value={`activity:${a.id}`}>
                {a.number}. {a.name}
              </option>
            ))}
        </optgroup>
      </>
    );
  };
  if (removing) {
    return (
      <Confirm title={`Remove ${trophy.name}?`} action="Remove trophy" danger error={task.error} onClose={() => setRemoving(false)} onConfirm={() => void task.run(() => client.put("trophy", trophy.id, null)).then((ok) => ok && onClose())}>
        <p>No marks are touched. You can add it again later.</p>
      </Confirm>
    );
  }
  return (
    <Dialog
      title={isNew ? "New trophy" : trophy.name}
      wide
      onClose={onClose}
      actions={
        <>
          {!isNew ? (
            <Button kind="danger" onClick={() => setRemoving(true)}>
              Remove
            </Button>
          ) : null}
          <Button kind="main" disabled={task.busy || !form.name.trim() || !form.sources.length} onClick={() => void task.run(() => client.put("trophy", trophy.id, { ...form, name: form.name.trim() })).then((ok) => ok && onClose())}>
            Save
          </Button>
        </>
      }
    >
      <div className="cols">
        <Field label="Name">
          <Input value={form.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="What it is for">
          <Input value={form.description ?? ""} placeholder="Construction" onChange={(e) => set({ description: e.target.value })} />
        </Field>
        {state.divisions.length ? (
          <Field label="Open to">
            <Select value={form.divisionId ?? ""} onChange={(e) => set({ divisionId: e.target.value || null })}>
              <option value="">Every team</option>
              {state.divisions.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
      </div>

      <h3>What counts</h3>
      <div className="picks">
        {form.sources.map((s, i) => (
          <div key={keyOf(s)} className="row">
            <span className="grow with-mark">
              <SectionMark section={sourceSection(state, s)} small /> {sourceName(state, s)}
            </span>
            {form.mode === "weighted" ? (
              <span className="row">
                <NumberInput aria-label={`Weight of ${sourceName(state, s)}`} value={s.weight ?? null} empty={0} style={{ width: "5.5rem" }} onChange={(v) => set({ sources: form.sources.map((x, j) => (j === i ? { ...x, weight: v ?? 0 } : x)) })} />%
              </span>
            ) : null}
            <Button kind="quiet" className="btn-small" onClick={() => set({ sources: form.sources.filter((_, j) => j !== i) })}>
              Remove
            </Button>
          </div>
        ))}
        <Select aria-label="Add something that counts" value="" onChange={(e) => e.target.value && set({ sources: [...form.sources.filter((s) => s.type !== "all" || form.mode === "weighted"), fromKey(e.target.value)] })}>
          <option value="">Add a section or activity…</option>
          {options(form.sources)}
        </Select>
      </div>
      {form.mode === "weighted" && weights !== 100 ? <Notice kind="warn">The parts add up to {num(weights)}%, not 100%.</Notice> : null}

      <MoreOptions label="Percentages, places, ties and penalties" used={form.mode === "weighted" || !!form.tieBreakers?.length || form.places !== 3}>
      <div className="cols">
        <Field label="How it adds up" hint={form.mode === "sum" ? "Points from each activity are added together." : "Each part counts for a fixed percentage, however many points it has."}>
          <Select value={form.mode} onChange={(e) => set({ mode: e.target.value as Trophy["mode"] })}>
            <option value="sum">Add up the points</option>
            <option value="weighted">Weighted percentages</option>
          </Select>
        </Field>
        <Field label="Places announced">
          <NumberInput value={form.places} onChange={(v) => v && v >= 1 && set({ places: Math.floor(v) })} />
        </Field>
      </div>
      <h3>Ties</h3>
      <p className="soft">When totals are equal, these are compared in order. If they are equal too, the place is shared.</p>
      <div className="picks">
        {(form.tieBreakers ?? []).map((s, i) => (
          <div key={keyOf(s)} className="row">
            <span className="grow">
              {i + 1}. {sourceName(state, s)}
            </span>
            <Button kind="quiet" className="btn-small" onClick={() => set({ tieBreakers: form.tieBreakers!.filter((_, j) => j !== i) })}>
              Remove
            </Button>
          </div>
        ))}
        <Select aria-label="Add a tie-breaker" value="" onChange={(e) => e.target.value && set({ tieBreakers: [...(form.tieBreakers ?? []), fromKey(e.target.value)] })}>
          <option value="">Add a tie-breaker…</option>
          {options(form.tieBreakers ?? [])}
        </Select>
      </div>
      <Check label="Take off competition penalties" checked={form.penalties} onChange={(penalties) => set({ penalties })} />
      <Check label="This is an overall trophy" hint="Announced last at the prize-giving." checked={!!form.overall} onChange={(overall) => set({ overall })} />
      </MoreOptions>
      <Problem>{task.error}</Problem>
    </Dialog>
  );
}

function ShareTemplate() {
  const state = useComp();
  const client = useClient();
  const [name, setName] = useState(state.settings.name.replace(/\s*\b20\d\d\b\s*/, " ").trim());
  const [summary, setSummary] = useState("");
  const [author, setAuthor] = useState("");
  const [mine, setMine] = useState<TemplateCard[]>([]);
  const task = useTask();
  const load = () => client.call<TemplateCard[]>("templates").then(setMine, () => {});
  useEffect(() => void load(), []);

  const make = (): Template => {
    const lists: Record<string, { id: Id }[]> = { division: state.divisions, section: state.sections, activity: state.activities, trophy: state.trophies };
    const { startDate: _, endDate: __, frozen: ___, ...settings } = state.settings;
    return {
      format: "trophybase.template/1",
      id: "",
      name: name.trim(),
      summary: summary.trim(),
      author: author.trim() || undefined,
      docs: [
        { entity: "comp", key: "main", data: { ...settings, frozen: false } },
        ...CONFIG_ENTITIES.flatMap((e: Entity) => (lists[e] ?? []).map((x) => ({ entity: e, key: x.id, data: e === "activity" && (x as WithId<Activity>).status === "locked" ? { ...strip(x), status: "open" } : strip(x) }))),
      ],
    };
  };
  return (
    <>
    <Link className="crumb" href="/setup">
      ← Details
    </Link>
    <div className="sections">
      <Section title="Share as a template" hint="A template holds the activities, criteria, divisions and trophies. Teams, people and marks are never included.">
        <div className="cols">
          <Field label="Template name">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Your group or name">
            <Input value={author} onChange={(e) => setAuthor(e.target.value)} />
          </Field>
        </div>
        <Field label="What it is for">
          <Input value={summary} placeholder="Weekend patrol camp for 20 teams, 48 bases" onChange={(e) => setSummary(e.target.value)} />
        </Field>
        <div className="row">
          <Button icon="download" disabled={!name.trim()} onClick={() => download(`${name.trim()}.template.json`, JSON.stringify(make(), null, 1))}>
            Save as a file
          </Button>
          <Button kind="main" icon="publish" disabled={!name.trim() || task.busy} onClick={() => void task.run(() => client.call("templates", make())).then((ok) => void (ok && load()))}>
            Publish for everyone
          </Button>
        </div>
        <p className="small soft">Published templates are visible to anyone who starts a competition on this server. Check the instructions for answers you do not want competitors to see.</p>
        <Problem>{task.error === "Nothing here." ? "Templates are published from the cloud. Save a file here and open it there instead." : task.error}</Problem>
        {mine.length ? (
          <>
            <h3>Published from this competition</h3>
            <ul className="list list-wide">
              {mine.map((t) => (
                <li key={t.id} className="item item-still">
                  <span className="item-main">
                    <strong>{t.name}</strong>
                    <span>Published {ago(t.publishedAt)}, offered to everyone under New competition</span>
                  </span>
                  <Button className="btn-small" disabled={task.busy} onClick={() => void task.run(() => client.call(`templates/${t.id}`, undefined, "DELETE")).then(load)}>
                    Take down
                  </Button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </Section>
    </div>
    </>
  );
}
