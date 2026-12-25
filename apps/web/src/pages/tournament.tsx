import { bracket, drawPools, matchResult, poolTable, randomId, roundRobin, tournamentStandings, type Activity, type ActivityResult, type Id, type Match, type Team, type WithId } from "@trophybase/core";
import { useMemo, useState } from "react";
import { num, ordinal, plural } from "../lib/format.ts";
import { useAccess, useClient, useComp } from "../lib/hooks.ts";
import { Button, Check, Confirm, Dialog, Empty, Field, Icon, IconButton, Input, Notice, NumberInput, Select, Tabs, TeamNumber } from "../ui.tsx";

type Fixture = WithId<Match>;
const roundName = (r: number) => (r === 1 ? "Final" : r === 0 ? "Third place" : r === 2 ? "Semi-finals" : r === 4 ? "Quarter-finals" : `Last ${r * 2}`);

export function TournamentPage({ activity, result, blocked }: { activity: WithId<Activity>; result: ActivityResult; blocked: boolean }) {
  const state = useComp();
  const access = useAccess();
  const matches = state.matches.get(activity.id) ?? [];
  const teams = new Map(state.teams.map((t) => [t.id, t]));
  // Seniors and juniors that are ranked separately also play separately.
  const groups =
    activity.rankWithin === "division"
      ? state.divisions.map((d) => ({ id: d.id, name: d.name })).filter((d) => [...result.rows.keys()].some((id) => teams.get(id)?.divisionId === d.id))
      : [{ id: "", name: "Everyone" }];
  const [group, setGroup] = useState(groups[0]?.id ?? "");
  const [view, setView] = useState<"matches" | "table">("matches");
  const [drawing, setDrawing] = useState(false);
  const ids = useMemo(() => new Set([...result.rows.keys()].filter((id) => !group || teams.get(id)?.divisionId === group)), [result, group]);
  const mine = matches.filter((m) => (m.a && ids.has(m.a)) || (m.b && ids.has(m.b)));
  const left = mine.filter((m) => matchResult(m) === null).length;

  return (
    <>
      {groups.length > 1 ? <Tabs label="Division" value={group} onChange={setGroup} options={groups.map((g) => [g.id, g.name])} /> : null}
      <div className="row between">
        <Tabs label="View" value={view} onChange={setView} options={[["matches", <><Icon name="tournament" /> Matches</>], ["table", <><Icon name="award" /> Standings</>]]} />
        <span className="row">
          {mine.length ? <span className="soft">{left ? `${plural(left, "match", "matches")} to play` : "All played"}</span> : null}
          {access.runs(activity.id) && !blocked ? <Button icon="tournament" onClick={() => setDrawing(true)}>{mine.length ? "Change the draw" : "Make the draw"}</Button> : null}
        </span>
      </div>
      {!mine.length ? (
        <Empty icon="tournament" title="No matches yet">
          <p>{access.runs(activity.id) ? "Make the draw to split the teams into pools and create every match." : "The scorers have not made the draw yet."}</p>
        </Empty>
      ) : view === "matches" ? (
        <Matches activity={activity} matches={mine} teams={teams} blocked={blocked} />
      ) : (
        <Standings activity={activity} matches={mine} teams={teams} ids={ids} />
      )}
      {drawing ? <DrawDialog activity={activity} matches={mine} all={matches} ids={ids} teams={teams} onClose={() => setDrawing(false)} /> : null}
    </>
  );
}

function Matches({ activity, matches, teams, blocked }: { activity: WithId<Activity>; matches: Fixture[]; teams: Map<Id, Team>; blocked: boolean }) {
  const [filter, setFilter] = useState("");
  const [hide, setHide] = useState(false);
  const blocks = new Map<string, Fixture[]>();
  for (const m of matches) {
    const name = m.stage === "pool" ? `Pool ${m.pool}` : roundName(m.round ?? 1);
    blocks.set(name, [...(blocks.get(name) ?? []), m]);
  }
  const names = [...blocks.keys()];
  return (
    <>
      <div className="row">
        <Select aria-label="Pool or round" className="input fit" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">Every pool and round</option>
          {names.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </Select>
        <Check label="Hide played matches" checked={hide} onChange={setHide} />
      </div>
      {names
        .filter((n) => !filter || n === filter)
        .map((n) => {
          const list = blocks.get(n)!.filter((m) => !hide || matchResult(m) === null);
          return list.length ? (
            <section key={n} className="stack-s">
              <h2>{n}</h2>
              <div className="list">
                {list.map((m) => (
                  <FixtureRow key={m.id} activity={activity} match={m} teams={teams} blocked={blocked} />
                ))}
              </div>
            </section>
          ) : null;
        })}
    </>
  );
}

function FixtureRow({ activity, match: m, teams, blocked }: { activity: WithId<Activity>; match: Fixture; teams: Map<Id, Team>; blocked: boolean }) {
  const client = useClient();
  const [more, setMore] = useState(false);
  const result = matchResult(m);
  const save = (change: Partial<Match>) => {
    const { id, ...drawn } = m;
    void client.update("match", `${activity.id}/${id}`, change, drawn).catch(() => {});
  };
  const side = (s: "a" | "b") => {
    const team = teams.get(m[s] ?? "");
    return (
      <button
        type="button"
        className={`side ${result === s ? "won" : ""} ${m.forfeit === s ? "no-show" : ""}`}
        disabled={blocked || !team}
        aria-pressed={result === s}
        aria-label={`${team?.name ?? "To be decided"}${result === s ? ", won" : ", tap if they won"}`}
        onClick={() => save(result === s ? { result: null, forfeit: null, sa: null, sb: null } : { result: s, forfeit: null, ...(consistent(m, s) ? {} : { sa: null, sb: null }) })}
      >
        <TeamNumber n={team?.number ?? "?"} />
        <span>{team?.name ?? "To be decided"}</span>
      </button>
    );
  };
  const goal = (s: "sa" | "sb", v: number | null) => save({ [s]: v, result: null, forfeit: null });
  return (
    <div className="fixture">
      {side("a")}
      <div className="fixture-mid">
        <NumberInput aria-label={`Score, ${teams.get(m.a ?? "")?.name}`} value={m.sa ?? null} disabled={blocked} onChange={(v) => goal("sa", v)} />
        <span aria-hidden>–</span>
        <NumberInput aria-label={`Score, ${teams.get(m.b ?? "")?.name}`} value={m.sb ?? null} disabled={blocked} onChange={(v) => goal("sb", v)} />
        <IconButton icon="more" label="More for this match" disabled={blocked} onClick={() => setMore(true)} />
      </div>
      {side("b")}
      {m.court || m.time || result === "draw" || m.forfeit ? (
        <span className="small soft">{[m.time, m.court, result === "draw" ? "Draw" : "", m.forfeit ? "Won by no-show" : ""].filter(Boolean).join(" · ")}</span>
      ) : null}
      {more ? (
        <Dialog title="Match" onClose={() => setMore(false)} actions={<Button kind="main" onClick={() => setMore(false)}>Done</Button>}>
          <div className="row">
            {(["a", "b"] as const).map((s) => (
              <Button key={s} onClick={() => save({ forfeit: s, result: null, sa: null, sb: null })}>
                {teams.get(m[s] ?? "")?.name ?? "?"} did not show up
              </Button>
            ))}
            {m.stage === "pool" ? <Button onClick={() => save({ result: "draw", forfeit: null })}>Draw</Button> : null}
            <Button onClick={() => save({ forfeit: null, result: null, sa: null, sb: null })}>Clear the result</Button>
          </div>
          <div className="cols">
            <Field label="Court or place">
              <Input defaultValue={m.court} onBlur={(e) => save({ court: e.target.value || undefined })} />
            </Field>
            <Field label="Time">
              <Input type="time" defaultValue={m.time} onBlur={(e) => save({ time: e.target.value || undefined })} />
            </Field>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

/** Whether a typed score already agrees that this side won. */
const consistent = (m: Match, s: "a" | "b") => m.sa != null && m.sb != null && (s === "a" ? m.sa > m.sb : m.sb > m.sa);

function Standings({ activity, matches, teams, ids }: { activity: WithId<Activity>; matches: Fixture[]; teams: Map<Id, Team>; ids: ReadonlySet<Id> }) {
  if (activity.scoring.kind !== "tournament") return null;
  const t = activity.scoring;
  const pools = [...new Set(matches.filter((m) => m.stage === "pool").map((m) => m.pool ?? ""))].sort();
  const overall = tournamentStandings(t, matches, ids);
  const table = (rows: ReturnType<typeof poolTable>, places: boolean) => (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {places ? <th>Place</th> : null}
            <th>Team</th>
            <th className="num">Played</th>
            <th className="num">Won</th>
            <th className="num">Drawn</th>
            <th className="num">Lost</th>
            <th className="num hide-small">For</th>
            <th className="num hide-small">Against</th>
            <th className="num">Points</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.teamId}>
              {places ? <td className="place">{r.place ?? "–"}</td> : null}
              <td>
                <span className="team">
                  <TeamNumber n={teams.get(r.teamId)?.number ?? ""} /> {teams.get(r.teamId)?.name}
                </span>
              </td>
              <td className="num">{r.decided}</td>
              <td className="num">{r.won}</td>
              <td className="num">{r.drawn}</td>
              <td className="num">{r.lost}</td>
              <td className="num hide-small">{num(r.scored)}</td>
              <td className="num hide-small">{num(r.conceded)}</td>
              <td className="num total-cell">{num(r.points)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <>
      <section className="stack-s">
        <h2>Overall</h2>
        {!overall.finished ? <p className="soft">Bonus points for {t.table.map((_, i) => ordinal(i + 1)).join(", ") || "places"} are added once every match has a result.</p> : null}
        {table(overall.rows, true)}
      </section>
      {pools.length > 1
        ? pools.map((p) => (
            <section key={p} className="stack-s">
              <h2>Pool {p}</h2>
              {table(poolTable(t, matches, poolTeams(matches, p), p), false)}
            </section>
          ))
        : null}
    </>
  );
}

const poolTeams = (matches: Match[], pool: string) =>
  new Set(matches.filter((m) => m.stage === "pool" && (m.pool ?? "") === pool).flatMap((m) => [m.a, m.b]).filter((x): x is Id => !!x));
const letter = (i: number) => String.fromCharCode(65 + (i % 26)) + (i >= 26 ? String(Math.floor(i / 26)) : "");

function DrawDialog({ activity, matches, all, ids, teams, onClose }: { activity: WithId<Activity>; matches: Fixture[]; all: Fixture[]; ids: ReadonlySet<Id>; teams: Map<Id, WithId<Team>>; onClose: () => void }) {
  const client = useClient();
  const players = [...ids].map((id) => teams.get(id)!);
  const havePools = players.some((t) => t.pool);
  const [count, setCount] = useState<number | null>(Math.max(1, Math.round(players.length / 5)));
  const [useOwn, setUseOwn] = useState(havePools);
  const [advance, setAdvance] = useState<number | null>(2);
  const [erase, setErase] = useState(false);
  const pools = useMemo(() => {
    if (useOwn) {
      const by = new Map<string, Id[]>();
      for (const t of players) by.set(t.pool || "?", [...(by.get(t.pool || "?") ?? []), t.id]);
      return [...by].sort(([a], [b]) => a.localeCompare(b));
    }
    return drawPools(players.map((t) => ({ id: t.id, group: t.group || t.name.replace(/\s*[-–"(]?\s*\b[A-H]\b["”)]?\s*$/, "") })), Math.min(count ?? 1, players.length)).map((p, i): [string, Id[]] => [letter(i), p]);
  }, [useOwn, count, ids]);

  const order = Math.max(0, ...all.map((m) => m.order)) + 1;
  const add = (list: Match[]) => client.putAll(list.map((m, i) => ({ entity: "match", key: `${activity.id}/${randomId(10)}`, data: { ...m, order: order + i } })));
  const remove = () => client.putAll(matches.map((m) => ({ entity: "match", key: `${activity.id}/${m.id}`, data: null })));

  const makePools = async () => {
    const rounds = pools.map(([pool, list]) => roundRobin(list).map((r) => r.map(([a, b]): Match => ({ stage: "pool", pool, order: 0, a, b }))));
    // Interleave the pools so every pool gets going in the first round.
    const longest = Math.max(0, ...rounds.map((r) => r.length));
    await add(Array.from({ length: longest }, (_, i) => rounds.flatMap((r) => r[i] ?? [])).flat());
    onClose();
  };

  const t = activity.scoring.kind === "tournament" ? activity.scoring : { win: 1, draw: 0, loss: 0 };
  const poolGames = matches.filter((m) => m.stage === "pool");
  const knockout = matches.filter((m) => m.stage === "knockout");
  const poolsDone = poolGames.length > 0 && poolGames.every((m) => matchResult(m) !== null);
  const names = [...new Set(poolGames.map((m) => m.pool ?? ""))].sort();
  // Winners first, then runners-up, so that winners are kept apart as long as possible.
  const qualified = Array.from({ length: advance ?? 1 }, (_, i) => names.map((p) => poolTable(t, poolGames, poolTeams(poolGames, p), p)[i]?.teamId)).flat().filter((x): x is Id => !!x);

  const startKnockout = async () => {
    const pairs = bracket(qualified);
    await add(pairs.map(([a, b]): Match => ({ stage: "knockout", round: pairs.length, order: 0, a, b, ...(b ? {} : { result: "a" as const }) })));
    onClose();
  };

  const last = knockout.filter((m) => m.round).reduce((r, m) => Math.min(r, m.round!), Infinity);
  const current = knockout.filter((m) => m.round === last);
  const settled = current.length > 0 && last > 1 && current.every((m) => ["a", "b"].includes(matchResult(m) ?? ""));
  const nextRound = async () => {
    const winner = (m: Match) => (matchResult(m) === "a" ? m.a : m.b) ?? null;
    const loser = (m: Match) => (matchResult(m) === "a" ? m.b : m.a) ?? null;
    const next: Match[] = [];
    for (let i = 0; i < current.length; i += 2) next.push({ stage: "knockout", round: last / 2, order: 0, a: winner(current[i]!), b: winner(current[i + 1]!) });
    if (last === 2 && loser(current[0]!) && loser(current[1]!)) next.unshift({ stage: "knockout", round: 0, order: 0, a: loser(current[0]!), b: loser(current[1]!) });
    await add(next);
    onClose();
  };

  if (erase) {
    const played = matches.filter((m) => matchResult(m) !== null).length;
    return (
      <Confirm title="Remove these matches?" action="Remove" danger onClose={() => setErase(false)} onConfirm={() => void remove().then(onClose)}>
        <p>
          {plural(matches.length, "match", "matches")} will go, {played ? `including ${plural(played, "result")}` : "none of them played"}. The history keeps a record.
        </p>
      </Confirm>
    );
  }
  return (
    <Dialog
      title={`Draw for ${activity.name}`}
      onClose={onClose}
      wide
      actions={
        !matches.length ? (
          <Button kind="main" disabled={players.length < 2} onClick={() => void makePools()}>
            Create {plural(pools.reduce((n, [, p]) => n + (p.length * (p.length - 1)) / 2, 0), "match", "matches")}
          </Button>
        ) : (
          <Button kind="danger" onClick={() => setErase(true)}>
            Remove all matches and start again
          </Button>
        )
      }
    >
      {!matches.length ? (
        <>
          {havePools ? <Check label="Use the pools from the team list" checked={useOwn} onChange={setUseOwn} /> : null}
          {!useOwn ? (
            <Field label="Number of pools" hint="Teams from the same group are kept apart where possible.">
              <NumberInput value={count} onChange={(v) => setCount(v && v >= 1 ? Math.floor(v) : null)} style={{ width: "7rem" }} />
            </Field>
          ) : null}
          <div className="pools">
            {pools.map(([name, list]) => (
              <div key={name}>
                <h3>Pool {name}</h3>
                {list.map((id) => (
                  <div key={id} className="team">
                    <TeamNumber n={teams.get(id)!.number} /> {teams.get(id)!.name}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          {!knockout.length ? (
            <section className="stack">
              <h3>Knockout rounds</h3>
              {!poolsDone ? <Notice kind="warn">Some pool matches have no result yet, so the best teams may still change.</Notice> : null}
              <Field label="Teams that go through from each pool">
                <NumberInput value={advance} onChange={(v) => setAdvance(v && v >= 1 ? Math.floor(v) : null)} style={{ width: "7rem" }} />
              </Field>
              <p className="soft">{qualified.map((id) => teams.get(id)?.name).join(", ")}</p>
              <div>
                <Button kind="main" disabled={qualified.length < 2} onClick={() => void startKnockout()}>
                  Start with {qualified.length === 2 ? "the final" : roundName(bracket(qualified).length).toLowerCase()}
                </Button>
              </div>
            </section>
          ) : last === 1 ? (
            <p>The final is drawn. There is nothing left to add.</p>
          ) : (
            <section className="stack">
              <h3>Next round</h3>
              {settled ? (
                <div>
                  <Button kind="main" onClick={() => void nextRound()}>
                    Send the winners to the {roundName(last / 2).toLowerCase()}
                  </Button>
                </div>
              ) : (
                <p>Every match in the {roundName(last).toLowerCase()} needs a winner first.</p>
              )}
            </section>
          )}
        </>
      )}
    </Dialog>
  );
}
