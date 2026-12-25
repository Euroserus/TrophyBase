import { REASONS, type Backup, type Outbox } from "@trophybase/core";
import { useEffect, useState } from "react";
import { siteName, useHubAccount } from "../lib/account.ts";
import { hub, serverInfo, type CloudStatus, type HubHealth } from "../lib/api.ts";
import { ago, clock, download, fileStamp, plural } from "../lib/format.ts";
import { handoverLink, pcAddress } from "../lib/handover.ts";
import { useAccess, useClient, useComp, useNow, usePreference, useStatus, useTask } from "../lib/hooks.ts";
import { Button, Confirm, Field, Fold, Input, Notice, PickFile, Problem } from "../ui.tsx";
import "./account.css";
import { Backups, PhoneAddress, useHubInfo } from "./pc.tsx";
import { describeData, describeKey } from "./progress.tsx";

export function SafetyPage() {
  const client = useClient();
  const access = useAccess();
  const status = useStatus();
  const now = useNow();
  const [server, setServer] = useState<HubHealth | null>(null);
  const task = useTask();
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    serverInfo().then(setServer, () => {});
  }, [status.phase]);
  const { code } = client.session;
  const refused = status.refused.length;
  const stuck = status.waiting > 0 && (status.phase === "offline" || status.phase === "trouble");

  const saveMarks = (everything: boolean) =>
    task.run(async () => {
      const box = await client.outbox(everything);
      download(`${code} marks ${client.me.name} ${fileStamp()}.json`, JSON.stringify(box));
    });

  return (
    <main className="page">
      <h1>Backup and connection</h1>
      <section className="panel stack">
        <h2>This device</h2>
        {status.waiting ? (
          <Notice kind="warn">{plural(status.waiting, "change is", "changes are")} stored here and will be sent as soon as there is a connection. It is safe to close the app.</Notice>
        ) : (
          <Notice kind="good">Everything captured here has reached {server?.kind === "hub" ? "the scoring PC" : "the cloud"}.</Notice>
        )}
        <p className="soft">
          Last in contact {ago(status.lastSync, now)}. {status.phase !== "synced" ? status.message : ""}
        </p>
        <div className="row">
          <Button kind={status.waiting ? "main" : "plain"} icon="refresh" onClick={() => void client.syncNow()}>
            Send and fetch now
          </Button>
        </div>
        <Problem>{task.error}</Problem>
      </section>

      {refused ? <Refused /> : null}
      <div className="folds">
      {server?.local ? <ThisPc /> : null}

      {access.at("judge") ? (
        <Fold icon="phone" title="Move marks without internet" status={stuck ? "For when there is no connection" : "Not needed now"} open={stuck}>
          {location.protocol === "https:" ? <HandOver /> : null}
          <h3>Save them to a file</h3>
          <p className="soft">Send the file by any means. A scorer or department head can load it on their own device.</p>
          <div>
            <Button icon="download" disabled={task.busy} onClick={() => void saveMarks(!status.waiting && !refused)}>
              Save my marks to a file
            </Button>
          </div>
      {access.at("head") ? (
        <>
          <h3>Load somebody else's file</h3>
          <p className="soft">If a phone cannot connect at all, its owner can save their marks to a file. Load it here; each mark keeps the name of the judge who gave it.</p>
          <div>
            <PickFile
              label="Load a marks file"
              accept=".json"
              disabled={task.busy}
              onFile={(f) =>
                void task.run(async () => {
                  const r = await client.deliver(JSON.parse(await f.text()) as Outbox);
                  setNote(`${plural(r.accepted, "mark was", "marks were")} accepted${r.refused.length ? `, ${r.refused.length} refused: ${[...new Set(r.refused.map((x) => REASONS[x.reason] ?? x.reason))].join(" ")}` : "."}`);
                })
              }
            />
          </div>
          {note ? <Notice kind="good">{note}</Notice> : null}
        </>
      ) : null}
        </Fold>
      ) : null}

      {access.at("admin") ? (
        <Fold icon="download" title="Complete backup" status="One file with everything">
          <p className="soft">
            One file with every mark, change and setting. Open it on any scoring PC to carry on from there.
            {access.at("owner") ? " It includes hashed passwords, so keep it private." : " Sign-ins are left out; an owner's backup includes them."}
          </p>
          <div>
            <Button
              icon="download"
              disabled={task.busy}
              onClick={() =>
                void task.run(async () => {
                  const b = await client.call<Backup>("backup");
                  download(`${b.code}_${fileStamp()}.trophybase.json`, JSON.stringify(b));
                })
              }
            >
              Download a backup
            </Button>
          </div>
        </Fold>
      ) : null}

      <Fold icon="user" title="Your sign-in" status={client.me.name}>
        <p>
          Signed in as {client.me.name} ({client.me.site ? "administrator of the website" : client.me.username}).
        </p>
        {client.me.site ? null : <ChangePassword />}
        <details>
          <summary>If marks seem to be missing from the server</summary>
          <div className="stack-s" style={{ marginTop: ".5rem" }}>
            <p className="soft">This sends every change ever made on this device again. Nothing is counted twice.</p>
            <div>
              <Button disabled={task.busy} onClick={() => void task.run(() => client.resendAll())}>
                Send everything again
              </Button>
            </div>
          </div>
        </details>
      </Fold>
      </div>
    </main>
  );
}

function Refused() {
  const { refused } = useStatus();
  const state = useComp();
  const client = useClient();
  return (
    <section className="panel stack">
      <h2>Not accepted</h2>
      <p className="soft">An admin can still let these in from the Progress page. They are not lost.</p>
      <ul className="list">
        {refused.map((e) => (
          <li key={e.hlc} className="item" style={{ cursor: "default" }}>
            <span className="item-main">
              <strong>
                {describeKey(state, e.event)} → {describeData(state, e.event, e.event.data)}
              </strong>
              <span>{REASONS[e.reason ?? ""] ?? e.reason}</span>
            </span>
            <Button className="btn-small" onClick={() => void client.dismissRefused(e.hlc)}>
              Hide
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** For a phone that has reached the scoring PC's Wi-Fi or hotspot, but not the internet. */
function HandOver() {
  const client = useClient();
  const status = useStatus();
  const [saved, setSaved] = usePreference("pc-address", "");
  const [address, setAddress] = useState(saved);
  const task = useTask();
  const target = pcAddress(address);
  return (
    <>
      <h3>Hand over to the scoring PC</h3>
      <p className="soft">No internet, but connected to the scoring PC's Wi-Fi or hotspot? Type the address shown on that PC and your marks go straight there.</p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void task.run(async () => {
            setSaved(address);
            const { events } = await client.outbox(!status.waiting);
            location.href = await handoverLink(target!, client.session, events);
          });
        }}
      >
        <div className="grow">
          <Field label="Address of the scoring PC" error={address && !target ? "It looks like 192.168.137.1:4780" : null}>
            <Input value={address} placeholder="192.168.137.1:4780" inputMode="url" autoCapitalize="none" autoComplete="off" onChange={(e) => setAddress(e.target.value)} />
          </Field>
        </div>
        <Button kind="main" type="submit" disabled={!target || task.busy}>
          Hand over {status.waiting ? plural(status.waiting, "mark") : "all my marks"}
        </Button>
      </form>
      <Problem>{task.error}</Problem>
    </>
  );
}

function ThisPc() {
  const client = useClient();
  const access = useAccess();
  const { info, setInfo, load } = useHubInfo();
  const now = useNow();
  if (!info) return null;
  const { compId, code } = client.session;
  const cloud = info.comps.find((c) => c.id === compId)?.cloud;
  const online = info.comps.find((c) => c.id === compId)?.devices.filter((d) => d.online && !d.here).length ?? 0;
  return (
    <>
      <Fold icon="phone" title="Phones at the venue" status={!info.addresses.length ? "This PC is not on a network" : online ? `${online} connected` : "Optional"} tone={online ? "good" : undefined}>
        <PhoneAddress addresses={info.addresses} path={`/join/${code}`} />
      </Fold>
      <CloudCopy compId={compId} me={access.me.id} cloud={cloud ?? null} owner={access.at("owner")} onChange={load} />
      <Fold icon="backup" title="Automatic backups" status={info.backupError ? "The last one failed" : info.lastBackup ? `Checked ${ago(info.lastBackup, now)}` : "The first follows shortly"} tone={info.backupError ? "bad" : info.lastBackup ? "good" : undefined} open={!!info.backupError}>
        <Backups info={info} onChange={setInfo} />
      </Fold>
    </>
  );
}

const WEBSITE = "https://trophybase.org";

/** The copy of this competition on the website, and the organiser's account that may make one. */
function CloudCopy({ compId, me, cloud, owner, onChange }: { compId: string; me: string; cloud: CloudStatus | null; owner: boolean; onChange: () => unknown }) {
  const now = useNow();
  const { linked, error, check, start, signOut } = useHubAccount();
  const [url, setUrl] = usePreference("cloud-url", WEBSITE);
  const [asking, setAsking] = useState<"copy" | "disconnect" | null>(null);
  const task = useTask();
  const account = linked?.account;
  const site = linked?.url ?? url;
  const close = () => {
    setAsking(null);
    task.clear();
  };

  const next = () => {
    if (cloud)
      return (
        <div>
          <Button onClick={() => setAsking("disconnect")}>Disconnect from the cloud</Button>
        </div>
      );
    if (linked?.waiting)
      return (
        <>
          <div>
            <h3>Type this code in your browser</h3>
            <p>A browser window has opened. Sign in there, type the code below, and allow this PC.</p>
          </div>
          <div className="ac-code">{linked.waiting.userCode}</div>
          <p className="soft">
            No window? Open this address on any phone or computer: <span className="ac-url">{linked.waiting.url}</span>
          </p>
          <div className="row">
            <Button disabled={task.busy} onClick={() => void task.run(signOut)}>
              Cancel
            </Button>
            <span className="soft" role="status">
              Waiting for you to confirm…
            </span>
          </div>
        </>
      );
    if (!linked) return null;
    if (!account)
      return (
        <>
          <div>
            <Button icon="signIn" disabled={task.busy || !url.trim()} onClick={() => void task.run(() => start(url.trim()))}>
              {task.busy ? "Connecting…" : "Sign in to the website"}
            </Button>
          </div>
          <details className="ac-quiet">
            <summary>The website is {siteName(url) || "not filled in"}. Use another one</summary>
            <Field label="Website address" hint={`Normally ${WEBSITE}`}>
              <Input value={url} placeholder={WEBSITE} inputMode="url" autoCapitalize="none" autoComplete="off" onChange={(e) => setUrl(e.target.value)} />
            </Field>
          </details>
        </>
      );
    if (account.status === "approved")
      return (
        <div>
          <Button kind="main" icon="sending" onClick={() => setAsking("copy")}>
            Copy to the cloud
          </Button>
        </div>
      );
    if (account.status === "blocked") return <Notice kind="bad">This account is blocked, so it cannot put competitions online. The competition on this PC is not affected.</Notice>;
    return (
      <Notice
        kind="warn"
        action={
          <Button disabled={task.busy} onClick={() => void task.run(check)}>
            {task.busy ? "Checking…" : "Check again"}
          </Button>
        }
      >
        An administrator still has to approve your account. Until then everything on this PC works as usual.
      </Notice>
    );
  };

  return (
    <Fold
      icon="cloud"
      title="Cloud copy"
      status={!cloud ? (linked?.waiting ? "Waiting for you to confirm" : "Not used. Everything stays on this PC") : cloud.error ? "Not in step" : cloud.upToDate ? "In step" : "Copying…"}
      tone={!cloud ? undefined : cloud.error ? "warn" : cloud.upToDate ? "good" : undefined}
      open={!!cloud?.error || !!linked?.waiting}
    >
      {!cloud ? (
        <p className="soft">This competition lives only on this PC. That is fine; the backups below still protect it. With a copy on the website, judges can also score from anywhere with a signal.</p>
      ) : cloud.error ? (
        <Notice kind="warn">
          {cloud.error} Last in step {ago(cloud.lastOk, now)}.
        </Notice>
      ) : cloud.upToDate ? (
        <Notice kind="good">
          In step with {cloud.url}, checked {ago(cloud.lastOk, now)}.
        </Notice>
      ) : (
        <Notice>Copying to {cloud.url}…</Notice>
      )}
      {owner && account ? (
        <div className="ac-head">
          <p>
            This PC is signed in to {siteName(site)} as <strong>{account.name}</strong> <span className="soft">({account.email})</span>.
          </p>
          <Button disabled={task.busy} onClick={() => void task.run(signOut)}>
            Sign out
          </Button>
        </div>
      ) : null}
      {owner ? next() : null}
      {asking ? null : <Problem>{task.error ?? linked?.error ?? (owner && !linked ? error : null)}</Problem>}
      {asking === "copy" ? (
        <Confirm
          title="Copy to the cloud"
          action={task.busy ? "Copying…" : "Copy"}
          busy={task.busy}
          error={task.error}
          onClose={close}
          onConfirm={() =>
            void task.run(async () => {
              try {
                await hub("upload", { compId, url: site, owner: me });
              } catch (e) {
                void check(); // the account may have been blocked or unlinked meanwhile
                throw e;
              }
              setAsking(null);
              onChange();
            })
          }
        >
          <p>People can then sign in at {siteName(site)} with the same code, usernames and passwords. Marks pass both ways whenever this PC has internet.</p>
        </Confirm>
      ) : null}
      {asking === "disconnect" ? (
        <Confirm
          title="Disconnect from the cloud?"
          action="Disconnect"
          danger
          busy={task.busy}
          error={task.error}
          onClose={close}
          onConfirm={() =>
            void task.run(async () => {
              await hub("unlink", { compId });
              setAsking(null);
              onChange();
            })
          }
        >
          <p>Both copies stay as they are, but marks no longer pass between them. You can connect again later.</p>
        </Confirm>
      ) : null}
    </Fold>
  );
}

function ChangePassword() {
  const client = useClient();
  const [password, setPassword] = useState("");
  const [done, setDone] = useState<number | null>(null);
  const task = useTask();
  return (
    <details>
      <summary>Change my password</summary>
      <form
        className="row"
        style={{ marginTop: ".5rem" }}
        onSubmit={(e) => {
          e.preventDefault();
          void task.run(() => client.call("password", { password })).then((ok) => ok && (setPassword(""), setDone(Date.now())));
        }}
      >
        <div className="grow">
          <Input type="password" aria-label="New password" placeholder="New password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <Button type="submit" disabled={task.busy || password.length < 6}>
          Change
        </Button>
      </form>
      <Problem>{task.error}</Problem>
      {done ? <Notice kind="good">Changed {clock(done)}.</Notice> : null}
    </details>
  );
}
