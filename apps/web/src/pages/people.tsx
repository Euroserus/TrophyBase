import { beyondHead, isScoped, manageableRoles, MIN_PASSWORD, ROLE_LABELS, type CompState, type Id, type Member, type MemberRequest, type MemberResponse, type Role, type WithId } from "@trophybase/core";
import { useState } from "react";
import { createPortal } from "react-dom";
import { plural } from "../lib/format.ts";
import { useAccess, useClient, useComp, useTask } from "../lib/hooks.ts";
import { hub, serverInfo } from "../lib/api.ts";
import { ROLE_ICONS, SectionMark, toned } from "../icons.tsx";
import { Button, Check, Dialog, Empty, Field, Icon, Input, Menu, Notice, PageHead, Problem, Qr, Select } from "../ui.tsx";
import { badgeLink } from "./join.tsx";

const assignment = (state: CompState, m: Member): string => {
  if (m.site) return "Administrator of the website, with an owner's rights";
  if (!isScoped(m.role)) return ROLE_LABELS[m.role].can;
  const list = m.activities ?? [];
  if (list.includes("*")) return "Every activity";
  const names = list.map((x) => (x.startsWith("s:") ? state.sections.find((s) => `s:${s.id}` === x)?.name : state.activities.find((a) => a.id === x)?.name)).filter(Boolean);
  return names.length ? names.join(", ") : "Nothing assigned yet";
};

interface Badge {
  member: WithId<Member>;
  secret: string;
}

/** Badges made on the scoring PC must open an address phones can reach, not localhost. The cloud comes first. */
async function phoneAddresses(compId: Id): Promise<string[]> {
  const server = await serverInfo().catch(() => null);
  if (!server?.local) return [location.origin];
  const info = await hub("info");
  const cloud = info.comps.find((c) => c.id === compId)?.cloud;
  return [...(cloud ? [cloud.url] : []), ...info.addresses];
}

export function PeoplePage() {
  const state = useComp();
  const client = useClient();
  const access = useAccess();
  const [editing, setEditing] = useState<WithId<Member> | "new" | null>(null);
  const [badges, setBadges] = useState<Badge[]>([]);
  const [addresses, setAddresses] = useState<string[]>([]);
  const [several, setSeveral] = useState(false);
  const [chosen, setChosen] = useState<Set<Id> | null>(null);
  const task = useTask();
  const people = state.members.filter((m) => m.active);
  const former = state.members.filter((m) => !m.active);
  const manageable = manageableRoles(access.me.role);
  /** Whoever holds a badge can mark everything that judge may, so a department head needs a say in all of it. */
  const mayBadge = (m: Member) => !beyondHead(access.me, access.scope, m.activities).length;
  const makeBadges = (list: WithId<Member>[]) =>
    task.run(async () => {
      const reachable = await phoneAddresses(client.session.compId);
      if (!reachable.length) throw new Error("Connect this PC to a network first, so that the badges have an address to open.");
      setAddresses(reachable);
      const made: Badge[] = [];
      for (const m of list) {
        const r = await client.call<MemberResponse>("members", { ...m, badge: true });
        made.push({ member: m, secret: r.badgeSecret! });
      }
      setBadges(made);
      setChosen(null);
    });
  const row = (m: WithId<Member>) => {
    const mayEdit = manageable.includes(m.role) && !m.site;
    return (
      <li key={m.id} className="row">
        {chosen && mayEdit && mayBadge(m) ? (
          <span className="pick">
            <Check
              label={<span hidden>{m.name}</span>}
              checked={chosen.has(m.id)}
              onChange={(on) => {
                const next = new Set(chosen);
                if (on) next.add(m.id);
                else next.delete(m.id);
                setChosen(next);
              }}
            />
          </span>
        ) : null}
        <button type="button" className="item grow" disabled={!mayEdit} onClick={() => setEditing(m)}>
          <span className="item-main">
            <strong>
              {m.name} {m.id === access.me.id ? <span className="soft">(you)</span> : null}
            </strong>
            <span>
              {m.site ? "" : `${m.username} · `}
              {assignment(state, m)}
            </span>
          </span>
          <span className="tag">
            <Icon name={m.site ? "publish" : ROLE_ICONS[m.role]} />
            {m.site ? "Website" : ROLE_LABELS[m.role].name}
          </span>
        </button>
      </li>
    );
  };

  return (
    <main className="page">
      <PageHead
        title={plural(people.length, "person", "people")}
        actions={
          chosen ? (
            <>
              <Button onClick={() => setChosen(null)}>Cancel</Button>
              <Button kind="main" disabled={!chosen.size || task.busy} onClick={() => void makeBadges(people.filter((m) => chosen.has(m.id)))}>
                {task.busy ? "Making badges…" : `Make ${plural(chosen.size, "badge")}`}
              </Button>
            </>
          ) : (
            <>
              <Button kind="main" icon="addPerson" onClick={() => setEditing("new")}>
                {access.at("admin") ? "Add a person" : "Add a judge"}
              </Button>
              <Menu>
                <Button icon="people" onClick={() => setSeveral(true)}>
                  Add several
                </Button>
                {people.length > 1 ? (
                  <Button icon="badge" onClick={() => setChosen(new Set(people.filter((m) => m.role === "judge" && mayBadge(m)).map((m) => m.id)))}>
                    Make QR badges
                  </Button>
                ) : null}
              </Menu>
            </>
          )
        }
      />
      {chosen ? <Notice>Choose who needs a badge. Scanning it signs them in without a password. A new badge replaces that person's old one.</Notice> : null}
      <Problem>{task.error}</Problem>
      <ul className="list list-wide">{people.map(row)}</ul>
      {people.length < 2 ? <Empty icon="phone" title="Only you so far">You can do all the scoring yourself. Add judges if they should mark on their own phones.</Empty> : null}
      {former.length ? (
        <details>
          <summary>{plural(former.length, "former member")}</summary>
          <ul className="list list-wide" style={{ marginTop: ".5rem" }}>
            {former.map(row)}
          </ul>
        </details>
      ) : null}
      {editing ? <PersonDialog person={editing === "new" ? null : editing} onClose={() => setEditing(null)} onBadge={(m) => (setEditing(null), void makeBadges([m]))} /> : null}
      {several ? <SeveralDialog onClose={() => setSeveral(false)} /> : null}
      {badges.length ? <BadgesDialog badges={badges} addresses={addresses} onClose={() => setBadges([])} /> : null}
    </main>
  );
}

const suggest = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.|\.$/g, "")
    .slice(0, 32);

function PersonDialog({ person, onClose, onBadge }: { person: WithId<Member> | null; onClose: () => void; onBadge: (m: WithId<Member>) => void }) {
  const client = useClient();
  const access = useAccess();
  const [form, setForm] = useState<Member>(person ?? { name: "", username: "", role: "judge", activities: [], active: true });
  const [named, setNamed] = useState(!!person);
  const [password, setPassword] = useState("");
  const task = useTask();
  const elsewhere = beyondHead(access.me, access.scope, person?.activities).length > 0;
  const set = (c: Partial<Member>) => setForm({ ...form, ...c });
  const save = (change: Partial<MemberRequest> = {}) =>
    task
      .run(() => client.call("members", { ...form, id: person?.id, ...(password ? { password } : {}), ...change } satisfies MemberRequest))
      .then((ok) => {
        if (!ok) return;
        void client.syncNow();
        onClose();
      });
  return (
    <Dialog
      title={person ? person.name : "Add a person"}
      onClose={onClose}
      actions={
        <>
          {person && person.id !== access.me.id && !elsewhere ? (
            <Button kind={person.active ? "danger" : "plain"} disabled={task.busy} onClick={() => void save({ active: !person.active })}>
              {person.active ? "Remove access" : "Give access again"}
            </Button>
          ) : null}
          {person?.active && !elsewhere ? <Button icon="badge" onClick={() => onBadge(person)}>New QR badge</Button> : null}
          <Button kind="main" disabled={task.busy || !form.name.trim() || !form.username || (!!password && password.length < MIN_PASSWORD)} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      {elsewhere ? <Notice>{person!.name} also marks for another department, so only an admin can change their name or how they sign in.</Notice> : null}
      <div className="cols" hidden={elsewhere}>
        <Field label="Name">
          <Input autoFocus value={form.name} onChange={(e) => set({ name: e.target.value, ...(named ? {} : { username: suggest(e.target.value) }) })} />
        </Field>
        <Field label="Username">
          <Input autoCapitalize="none" value={form.username} onChange={(e) => (setNamed(true), set({ username: e.target.value.toLowerCase().trim() }))} />
        </Field>
        <Field label={person ? "New password" : "Password"} hint={person ? "Leave empty to keep the current one." : "Optional if you give them a QR badge."}>
          <Input type="text" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Role">
          <Select value={form.role} onChange={(e) => set({ role: e.target.value as Role })}>
            {manageableRoles(access.me.role).map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r].name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <p className="soft">{ROLE_LABELS[form.role].can}.</p>
      {isScoped(form.role) ? <Assign label={form.role === "head" ? "In charge of" : "May mark"} value={form.activities ?? []} onChange={(activities) => set({ activities })} /> : null}
      <Problem>{task.error}</Problem>
    </Dialog>
  );
}

/** A department head is only offered what is theirs to give. The rest of what somebody marks stays as it is. */
function Assign({ label = "May mark", value, onChange }: { label?: string; value: string[]; onChange: (v: string[]) => void }) {
  const state = useComp();
  const access = useAccess();
  const mayGive = (grant: string) => !beyondHead(access.me, access.scope, [grant]).length;
  const has = new Set(value);
  const toggle = (k: string, on: boolean) => onChange(on ? [...value, k] : value.filter((x) => x !== k));
  const all = has.has("*");
  const groups = [...state.sections, null];
  return (
    <div className="stack-s">
      <strong>{label}</strong>
      <Check label="Every activity" disabled={!mayGive("*")} checked={all} onChange={(on) => onChange(on ? ["*"] : [])} />
      {!all
        ? groups.map((s) => {
            const items = state.activities.filter((a) => mayGive(a.id) && (s ? a.sectionId === s.id : !state.sections.some((x) => x.id === a.sectionId)));
            if (!items.length) return null;
            const whole = !!s && has.has(`s:${s.id}`);
            return (
              <details key={s?.id ?? "none"} open={whole || items.some((a) => has.has(a.id))} {...toned(s)}>
                <summary>
                  <SectionMark section={s} small /> {s?.name ?? "Other activities"}
                </summary>
                <div className="checks">
                  {s && mayGive(`s:${s.id}`) ? <Check label={<strong>All of {s.name}</strong>} checked={whole} onChange={(on) => toggle(`s:${s.id}`, on)} /> : null}
                  {!whole ? items.map((a) => <Check key={a.id} label={`${a.number}. ${a.name}`} checked={has.has(a.id)} onChange={(on) => toggle(a.id, on)} />) : null}
                </div>
              </details>
            );
          })
        : null}
    </div>
  );
}

function SeveralDialog({ onClose }: { onClose: () => void }) {
  const state = useComp();
  const client = useClient();
  const { me } = useAccess();
  const [text, setText] = useState("");
  const [activities, setActivities] = useState<string[]>(me.role === "head" ? (me.activities ?? []) : ["*"]);
  const [progress, setProgress] = useState(0);
  const task = useTask();
  const names = [...new Set(text.split(/[\r\n,;]+/).map((n) => n.trim()).filter(Boolean))];
  const add = () =>
    task.run(async () => {
      const taken = new Set(state.members.map((m) => m.username));
      for (const [i, name] of names.entries()) {
        setProgress(i + 1);
        const base = suggest(name).padEnd(2, "0");
        let username = base;
        for (let n = 2; taken.has(username); n++) username = `${base.slice(0, 29)}${n}`;
        taken.add(username);
        await client.call("members", { name, username, role: "judge", activities, active: true } satisfies MemberRequest);
      }
      void client.syncNow();
      onClose();
    });
  return (
    <Dialog
      title="Add several judges"
      onClose={onClose}
      actions={
        <Button kind="main" disabled={!names.length || task.busy} onClick={() => void add()}>
          {task.busy ? `Adding ${progress} of ${names.length}…` : `Add ${plural(names.length, "judge")}`}
        </Button>
      }
    >
      <Field label="Names, one on each line" hint="They get a username each. Give them QR badges to sign in with, or set passwords later.">
        <textarea className="input" autoFocus rows={8} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <Assign value={activities} onChange={setActivities} />
      <Problem>{task.error}</Problem>
    </Dialog>
  );
}

function BadgesDialog({ badges, addresses, onClose }: { badges: Badge[]; addresses: string[]; onClose: () => void }) {
  const state = useComp();
  const { code } = useClient().session;
  const [origin, setOrigin] = useState(addresses[0]!);
  const cards = (
    <div className="badges">
      {badges.map((b) => (
        <div key={b.member.id} className="badge-card">
          <Qr text={badgeLink(origin, code, b.member.id, b.secret)} size={150} />
          <div>
            <h2>{b.member.name}</h2>
            <p>{ROLE_LABELS[b.member.role].name}</p>
            {isScoped(b.member.role) ? <p className="small">{assignment(state, b.member)}</p> : null}
            <p className="small">{state.settings.name}. Scan with your phone's camera to sign in.</p>
          </div>
        </div>
      ))}
    </div>
  );
  return (
    <>
      <Dialog
        title={plural(badges.length, "QR badge")}
        wide
        onClose={onClose}
        actions={
          <Button kind="main" icon="print" onClick={() => window.print()}>
            Print
          </Button>
        }
      >
        <Notice kind="warn">Print or show these now: they cannot be shown again, only replaced. Whoever holds a badge can sign in as that person.</Notice>
        {addresses.length > 1 ? (
          <Field label="Address the badges open" hint={origin.startsWith("https:") ? "Works anywhere with a signal, and keeps working without one afterwards." : "Only works on this PC's Wi-Fi or hotspot."}>
            <Select value={origin} onChange={(e) => setOrigin(e.target.value)}>
              {addresses.map((a) => (
                <option key={a} value={a}>
                  {a.replace(/^https?:\/\//, "")}
                  {a.startsWith("https:") ? " (cloud)" : ""}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <p className="soft">They open {origin}.</p>
        )}
        <div className="paper">{cards}</div>
      </Dialog>
      {createPortal(<div className="print-only paper">{cards}</div>, document.body)}
    </>
  );
}
