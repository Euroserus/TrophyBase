import type { Account, AdminAccount, AdminComp, AdminLogEntry } from "@trophybase/core";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { accountCall, openAsAdmin, useAccount, useLoad } from "../lib/account.ts";
import { ago, plural } from "../lib/format.ts";
import { useTask } from "../lib/hooks.ts";
import { Button, Confirm, Dialog, Empty, Field, Input, Notice, PageHead, Problem, Select, Tabs } from "../ui.tsx";
import { accountMissing, AccountTop } from "./account.tsx";

const exact = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const When = ({ at }: { at: number }) => (
  <time dateTime={new Date(at).toISOString()} title={exact(at)}>
    {ago(at)}
  </time>
);

export function AdminPage() {
  const view = useAccount();
  const missing = accountMissing(view);
  if (missing) return missing;
  const { account } = view;
  if (account?.admin) return <Admin me={account} />;
  return (
    <>
      <AccountTop />
      <main className="ac-card-page">
        <div className="ac-card">
          <h1>For global admins only</h1>
          <p className="soft">{account ? `You are signed in as ${account.email}, which is not a global admin.` : "Sign in with a global admin's account to see this page."}</p>
          {account ? (
            <Link className="btn" href="/account">
              Go to your account
            </Link>
          ) : (
            <Link className="btn btn-main" href="/account?next=/admin">
              Sign in
            </Link>
          )}
        </div>
      </main>
    </>
  );
}

type Tab = "accounts" | "comps" | "log";

function Admin({ me }: { me: Account }) {
  const accounts = useLoad<AdminAccount[]>("admin/accounts");
  const comps = useLoad<AdminComp[]>("admin/comps");
  const log = useLoad<AdminLogEntry[]>("admin/log");
  const [tab, setTab] = useState<Tab>("accounts");
  const reload = () => {
    accounts.reload();
    comps.reload();
    log.reload();
  };
  useEffect(() => {
    const look = () => document.visibilityState === "visible" && reload();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [accounts.reload, comps.reload, log.reload]);
  const due = useMemo(() => accounts.data?.filter((a) => a.status === "pending").sort((a, b) => a.createdAt - b.createdAt), [accounts.data]);
  const count = (n: number | undefined) => (n === undefined ? "" : ` (${n})`);
  const trouble = accounts.error ?? comps.error ?? log.error;

  return (
    <>
      <AccountTop>
        <Link className="btn ac-ghost" href="/account">
          Your account
        </Link>
      </AccountTop>
      <main className="page ac-admin">
        <PageHead title="Administration" />
        {trouble ? (
          <Notice kind="bad" action={<Button onClick={reload}>Try again</Button>}>
            {trouble}
          </Notice>
        ) : null}
        {due ? (
          <section className="stack-s">
            <h2>
              Waiting for approval {due.length ? <span className="ac-count ac-count-due">{due.length}</span> : null}
            </h2>
            {due.length ? (
              <ul className="ac-due">
                {due.map((a) => (
                  <Waiting key={a.id} account={a} onDone={reload} />
                ))}
              </ul>
            ) : (
              <p className="soft">Nobody. New accounts appear here.</p>
            )}
          </section>
        ) : null}
        <Tabs<Tab>
          label="Show"
          value={tab}
          onChange={setTab}
          options={[
            ["accounts", `Accounts${count(accounts.data?.length)}`],
            ["comps", `Competitions${count(comps.data?.length)}`],
            ["log", "Log"],
          ]}
        />
        {tab === "accounts" && accounts.data ? <Accounts list={accounts.data} me={me} onDone={reload} /> : null}
        {tab === "comps" && comps.data ? <Competitions list={comps.data} onDone={reload} /> : null}
        {tab === "log" && log.data ? <Log list={log.data} /> : null}
      </main>
    </>
  );
}

const change = (a: AdminAccount, body: { status?: Account["status"]; admin?: boolean }) => accountCall<AdminAccount>(`admin/accounts/${encodeURIComponent(a.id)}`, body);

function Ways({ a }: { a: Account }) {
  return (
    <span className="ac-tags">
      {a.hasGoogle ? <span className="tag">Google</span> : null}
      {a.hasPassword ? <span className="tag">Password</span> : null}
      {a.verified ? null : (
        <span className="tag tag-warn" title="They have not shown that this address is theirs.">
          Email not confirmed
        </span>
      )}
    </span>
  );
}

function Waiting({ account: a, onDone }: { account: AdminAccount; onDone: () => void }) {
  const task = useTask();
  const decide = (status: "approved" | "blocked") => void task.run(() => change(a, { status }).then(onDone));
  return (
    <li>
      <div className="ac-main">
        <strong>{a.name}</strong> <Ways a={a} />
        <span>
          {a.email}, asked <When at={a.createdAt} />
        </span>
        {a.about ? <p className="ac-quote">{a.about}</p> : <p className="small soft">Wrote nothing about themselves yet.</p>}
        <Problem>{task.error}</Problem>
      </div>
      <div className="row">
        <Button icon="close" aria-label={`Block ${a.name}`} disabled={task.busy} onClick={() => decide("blocked")}>
          Block
        </Button>
        <Button kind="main" icon="check" aria-label={`Approve ${a.name}`} disabled={task.busy} onClick={() => decide("approved")}>
          Approve
        </Button>
      </div>
    </li>
  );
}

const STATUS = { approved: ["Competition leader", "tag-good"], pending: ["Waiting", "tag-warn"], blocked: ["Blocked", "tag-bad"] } as const;

function Status({ a }: { a: AdminAccount }) {
  const [text, look] = STATUS[a.status];
  return (
    <span className="ac-tags">
      {a.admin ? <span className="tag tag-good">Global admin</span> : <span className={`tag ${look}`}>{text}</span>}
    </span>
  );
}

function Accounts({ list, me, onDone }: { list: AdminAccount[]; me: Account; onDone: () => void }) {
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState<"all" | "admin" | Account["status"]>("all");
  const [open, setOpen] = useState<string | null>(null);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = list
    .filter((a) => (only === "all" ? true : only === "admin" ? a.admin : a.status === only))
    .filter((a) => words.every((w) => `${a.name} ${a.email} ${a.about}`.toLowerCase().includes(w)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const managed = list.find((a) => a.id === open);
  return (
    <section className="stack-s">
      <div className="ac-tools">
        <Input type="search" aria-label="Search accounts" placeholder="Name, email or group" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select aria-label="Show accounts" value={only} onChange={(e) => setOnly(e.target.value as typeof only)}>
          <option value="all">Everyone</option>
          <option value="approved">Competition leaders</option>
          <option value="pending">Waiting</option>
          <option value="blocked">Blocked</option>
          <option value="admin">Global admins</option>
        </Select>
      </div>
      {rows.length ? (
        <div className="table-wrap ac-table">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>Signs in with</th>
                <th className="num">Competitions</th>
                <th>Last seen</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td>
                    <div className="ac-main">
                      <strong>{a.name}</strong>
                      <span>{a.email}</span>
                    </div>
                  </td>
                  <td>
                    <Status a={a} />
                  </td>
                  <td>
                    <Ways a={a} />
                  </td>
                  <td className="num" data-label="Competitions:">
                    {a.comps}
                  </td>
                  <td className="nowrap" data-label="Last seen:">
                    {a.lastSeen ? <When at={a.lastSeen} /> : "never"}
                  </td>
                  <td>
                    {a.id === me.id ? (
                      <span className="tag">You</span>
                    ) : (
                      <Button className="btn-small" aria-label={`Manage ${a.name}`} onClick={() => setOpen(a.id)}>
                        Manage
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="Nobody found" />
      )}
      {managed ? <Manage key={managed.id} me={me} account={managed} onClose={() => setOpen(null)} onDone={onDone} /> : null}
    </section>
  );
}

function Manage({ me, account: a, onClose, onDone }: { me: Account; account: AdminAccount; onClose: () => void; onDone: () => void }) {
  const task = useTask();
  const [asking, setAsking] = useState<"block" | "take" | "admin" | "delete" | null>(null);
  const [link, setLink] = useState<{ url: string; expiresAt: number } | null>(null);
  const update = (body: Parameters<typeof change>[1]) =>
    void task.run(async () => {
      await change(a, body);
      setAsking(null);
      onDone();
    });
  const cancel = () => {
    setAsking(null);
    task.clear();
  };

  if (asking === "delete")
    return (
      <Confirm
        title={`Delete the account of ${a.name}?`}
        action="Delete account"
        danger
        busy={task.busy}
        error={task.error}
        onClose={cancel}
        onConfirm={() =>
          void task.run(async () => {
            await accountCall(`admin/accounts/${encodeURIComponent(a.id)}/delete`, {});
            onDone();
            onClose();
          })
        }
      >
        <p>{a.comps ? `They have ${plural(a.comps, "competition")} online. That stays, and people can still sign in with the code, but it no longer belongs to an account.` : "They have no competitions online."} They can create a new account with the same address, and would wait for approval again.</p>
        <p>To keep somebody out, block them instead.</p>
      </Confirm>
    );
  if (asking === "block")
    return (
      <Confirm title={`Block ${a.name}?`} action="Block" danger busy={task.busy} error={task.error} onClose={cancel} onConfirm={() => update({ status: "blocked" })}>
        <p>They are signed out everywhere, and cannot put new competitions online. Competitions that are already online keep working.</p>
      </Confirm>
    );
  if (asking === "take")
    return (
      <Confirm title={`Remove ${a.name} as a competition leader?`} action="Remove rights" danger busy={task.busy} error={task.error} onClose={cancel} onConfirm={() => update({ status: "pending" })}>
        <p>They cannot put new competitions online, nor open theirs from the account page, until somebody approves them again. Competitions that are already online keep working.</p>
      </Confirm>
    );
  if (asking === "admin")
    return (
      <Confirm title={`Make ${a.name} a global admin?`} action="Make global admin" busy={task.busy} error={task.error} onClose={cancel} onConfirm={() => update({ admin: true })}>
        <p>They can then decide who is a competition leader, and open, change and delete every competition on the website.{me.permanent ? "" : " They can also make other global admins."}</p>
      </Confirm>
    );

  const fixed = a.permanent || (a.admin && !me.appoints);
  return (
    <Dialog title={a.name} onClose={onClose}>
      <div>
        <Status a={a} /> <Ways a={a} />
      </div>
      <dl className="ac-facts">
        <dt>Email</dt>
        <dd>{a.email}</dd>
        <dt>About</dt>
        <dd>{a.about || "Nothing written"}</dd>
        <dt>Created</dt>
        <dd>{exact(a.createdAt)}</dd>
        <dt>Last seen</dt>
        <dd>{a.lastSeen ? exact(a.lastSeen) : "Never"}</dd>
        <dt>Competitions</dt>
        <dd>{a.comps}</dd>
      </dl>
      <Problem>{task.error}</Problem>
      {link ? <ResetLink link={link} account={a} /> : null}
      {fixed ? <Notice>{a.permanent ? "This is the main global admin, set by the website itself." : "Only the main global admin can change other global admins."}</Notice> : null}
      <ul className="ac-rows" hidden={fixed}>
        {a.status !== "approved" ? (
          <li>
            <p className="ac-main">
              <span>Makes them a competition leader, who may put competitions online.</span>
            </p>
            <Button kind="main" disabled={task.busy} onClick={() => update({ status: "approved" })}>
              {a.status === "blocked" ? "Unblock and approve" : "Approve"}
            </Button>
          </li>
        ) : null}
        {link || a.status === "blocked" ? null : (
          <li>
            <p className="ac-main">
              <span>{a.hasPassword ? "For somebody who forgot their password." : "Lets them sign in with a password as well as Google."}</span>
            </p>
            <Button disabled={task.busy} onClick={() => void task.run(async () => setLink(await accountCall(`admin/accounts/${encodeURIComponent(a.id)}/reset-link`, {}))).then((ok) => ok && onDone())}>
              Make a reset link
            </Button>
          </li>
        )}
        {a.status === "approved" && !a.admin ? (
          <li>
            <p className="ac-main">
              <span>They are a competition leader, and may put competitions online.</span>
            </p>
            <Button disabled={task.busy} onClick={() => setAsking("take")}>
              Remove as leader
            </Button>
          </li>
        ) : null}
        {a.status === "approved" && me.appoints ? (
          <li>
            <p className="ac-main">
              <span>{a.admin ? "They can approve people, and open every competition." : "Lets them approve people and open every competition, like you."}</span>
            </p>
            {a.admin ? (
              <Button disabled={task.busy} onClick={() => update({ admin: false })}>
                Remove as global admin
              </Button>
            ) : (
              <Button disabled={task.busy} onClick={() => setAsking("admin")}>
                Make global admin
              </Button>
            )}
          </li>
        ) : null}
        <li>
          <p className="ac-main">
            <span>{a.status === "blocked" ? "Removes the account. They could create a new one." : "Blocking signs them out. Deleting removes the account."}</span>
          </p>
          <div className="row">
            {a.status === "blocked" ? null : (
              <Button kind="danger" disabled={task.busy} onClick={() => setAsking("block")}>
                Block
              </Button>
            )}
            <Button kind="danger" disabled={task.busy} onClick={() => setAsking("delete")}>
              Delete
            </Button>
          </div>
        </li>
      </ul>
    </Dialog>
  );
}

function ResetLink({ link, account }: { link: { url: string; expiresAt: number }; account: AdminAccount }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="stack-s">
      <Field label="Reset link, shown only now" hint={`Works once, until ${exact(link.expiresAt)}. Send it only to ${account.name}: whoever opens it can take over the account.`}>
        <Input readOnly value={link.url} onFocus={(e) => e.target.select()} />
      </Field>
      <div className="row">
        <Button kind="main" onClick={() => void navigator.clipboard?.writeText(link.url).then(() => setCopied(true), () => {})}>
          Copy link
        </Button>
        {copied ? <span className="tag tag-good">Copied</span> : null}
      </div>
    </div>
  );
}

function Competitions({ list, onDone }: { list: AdminComp[]; onDone: () => void }) {
  const [search, setSearch] = useState("");
  const [deleting, setDeleting] = useState<AdminComp | null>(null);
  const [, go] = useLocation();
  const task = useTask();
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = list
    .filter((c) => words.every((w) => `${c.code} ${c.name} ${c.owner?.name ?? ""} ${c.owner?.email ?? ""}`.toLowerCase().includes(w)))
    .sort((a, b) => b.createdAt - a.createdAt);
  if (!list.length) return <Empty title="No competitions online yet" />;
  return (
    <section className="stack-s">
      <div className="ac-tools">
        <Input type="search" aria-label="Search competitions" placeholder="Code, name or owner" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <p className="soft">You can open every competition with an owner's rights. You then appear under People there, and in the log here.</p>
      <Problem>{task.error}</Problem>
      {rows.length ? (
        <div className="table-wrap ac-table">
          <table>
            <thead>
              <tr>
                <th>Competition</th>
                <th>Code</th>
                <th>Owner</th>
                <th>Created</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>
                    <div className="ac-main">
                      <strong>{c.name}</strong>
                    </div>
                  </td>
                  <td data-label="Code:">
                    <Link href={`/r/${c.code}`}>{c.code}</Link>
                  </td>
                  <td data-label="Owner:">{c.owner ? <span title={c.owner.email}>{c.owner.name}</span> : <span className="soft">No account</span>}</td>
                  <td className="nowrap" data-label="Created:">
                    <When at={c.createdAt} />
                  </td>
                  <td>
                    <Button className="btn-small" aria-label={`Open ${c.name}`} disabled={task.busy} onClick={() => void task.run(async () => go(`/c/${encodeURIComponent((await openAsAdmin(c.id)).sid)}/`))}>
                      Open
                    </Button>{" "}
                    <Button className="btn-small" aria-label={`Delete ${c.name}`} onClick={() => setDeleting(c)}>
                      Delete
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="Nothing found" />
      )}
      {deleting ? <DeleteComp key={deleting.id} comp={deleting} onClose={() => setDeleting(null)} onDone={onDone} /> : null}
    </section>
  );
}

function DeleteComp({ comp, onClose, onDone }: { comp: AdminComp; onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState("");
  const task = useTask();
  return (
    <Confirm
      title={`Delete ${comp.name}?`}
      action={task.busy ? "Deleting…" : "Delete for good"}
      danger
      busy={task.busy || code.trim().toUpperCase() !== comp.code}
      error={task.error}
      onClose={onClose}
      onConfirm={() =>
        void task.run(async () => {
          await accountCall(`admin/comps/${encodeURIComponent(comp.id)}/delete`, { code: comp.code });
          onDone();
          onClose();
        })
      }
    >
      <Notice kind="bad">Every mark, team and result of this competition on the website is lost for good. Nobody can bring it back.</Notice>
      <p>Ask {comp.owner?.name ?? "the organiser"} to download a complete backup first. A copy on a scoring PC stays there.</p>
      <Field label={`Type the code ${comp.code} to delete it`}>
        <Input autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
      </Field>
    </Confirm>
  );
}

function Log({ list }: { list: AdminLogEntry[] }) {
  const [shown, setShown] = useState(50);
  if (!list.length) return <Empty title="Nothing has happened yet" />;
  return (
    <section className="stack-s">
      <ul className="ac-log">
        {list.slice(0, shown).map((e, i) => (
          <li key={`${e.at}-${i}`}>
            <When at={e.at} />
            <span>{e.by}</span>
            <span>{e.what}</span>
          </li>
        ))}
      </ul>
      {list.length > shown ? (
        <div>
          <Button onClick={() => setShown(shown + 200)}>Show older</Button>
        </div>
      ) : null}
    </section>
  );
}
