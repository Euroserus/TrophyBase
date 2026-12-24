import { REASONS, type Backup, type Outbox } from "@trophybase/core";
import { useEffect, useState } from "react";
import { hub, serverInfo, type HubHealth, type HubInfo } from "../lib/api.ts";
import { ago, clock, download, fileStamp, plural } from "../lib/format.ts";
import { handoverLink, pcAddress } from "../lib/handover.ts";
import { useAccess, useClient, useComp, useNow, usePreference, useStatus, useTask } from "../lib/hooks.ts";
import { Button, Confirm, Field, Input, Notice, PickFile, Problem, Qr } from "../ui.tsx";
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
          <Button kind="main" onClick={() => void client.syncNow()}>
            Send and fetch now
          </Button>
          {access.at("judge") ? (
            <Button disabled={task.busy} onClick={() => void saveMarks(!status.waiting && !refused)}>
              Save my marks to a file
            </Button>
          ) : null}
        </div>
        <Problem>{task.error}</Problem>
      </section>

      {refused ? <Refused /> : null}
      {access.at("judge") && location.protocol === "https:" ? <HandOver /> : null}

      {access.at("scorer") ? (
        <section className="panel stack">
          <h2>Marks from another device</h2>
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
        </section>
      ) : null}

      {server?.local ? <ThisPc /> : null}

      {access.at("admin") ? (
        <section className="panel stack">
          <h2>Complete backup</h2>
          <p className="soft">
            One file with every mark, change and setting. Open it on any scoring PC to carry on from there.
            {access.at("owner") ? " It includes hashed passwords, so keep it private." : " Sign-ins are left out; an owner's backup includes them."}
          </p>
          <div>
            <Button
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
        </section>
      ) : null}

      <section className="panel stack">
        <h2>Account</h2>
        <p>
          Signed in as {client.me.name} ({client.me.username}).
        </p>
        <ChangePassword />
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
      </section>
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
    <section className="panel stack">
      <h2>Hand over to the scoring PC</h2>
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
    </section>
  );
}

function ThisPc() {
  const client = useClient();
  const access = useAccess();
  const now = useNow();
  const [info, setInfo] = useState<HubInfo | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [cloudUrl, setCloudUrl] = usePreference("cloud-url", "https://trophybase.org");
  const [key, setKey] = useState("");
  const [picked, setPicked] = useState(0);
  const [unlinking, setUnlinking] = useState(false);
  const task = useTask();
  const load = () => hub("info").then(setInfo, () => {});
  useEffect(() => {
    void load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  if (!info) return null;
  const { compId, code } = client.session;
  const cloud = info.comps.find((c) => c.id === compId)?.cloud;
  const address = info.addresses[Math.min(picked, info.addresses.length - 1)];
  return (
    <>
      <section className="panel stack">
        <h2>Phones at the venue</h2>
        {address ? (
          <div className="row" style={{ alignItems: "flex-start", gap: "1.25rem" }}>
            <Qr text={`${address}/join/${code}`} size={170} />
            <div className="stack-s grow">
              <p>Phones on the same Wi-Fi, or on this PC's hotspot, can score without internet. Scan this, or open:</p>
              <strong style={{ fontSize: "1.25rem" }}>{address}</strong>
              {info.addresses.length > 1 ? (
                <Button className="btn-small" onClick={() => setPicked((picked + 1) % info.addresses.length)}>
                  Not working? Try another address ({picked + 1} of {info.addresses.length})
                </Button>
              ) : null}
              <p className="small soft">Opened this way, a phone has to stay in range of this PC to open the app again. Judges who walk further should sign in on the cloud address before the event instead: that copy opens anywhere.</p>
            </div>
          </div>
        ) : (
          <Notice kind="warn">This PC is not on any network. Join a Wi-Fi network or switch on its mobile hotspot.</Notice>
        )}
      </section>

      <section className="panel stack">
        <h2>Cloud copy</h2>
        {cloud ? (
          <>
            {cloud.error ? (
              <Notice kind="warn">
                {cloud.error} Last in step {ago(cloud.lastOk, now)}.
              </Notice>
            ) : cloud.upToDate ? (
              <Notice kind="good">In step with {cloud.url}, checked {ago(cloud.lastOk, now)}.</Notice>
            ) : (
              <Notice>Copying to {cloud.url}…</Notice>
            )}
            {access.at("owner") ? (
              <div>
                <Button onClick={() => setUnlinking(true)}>Disconnect from the cloud</Button>
              </div>
            ) : null}
          </>
        ) : (
          <>
            <p className="soft">This competition lives only on this PC. That is fine; the backups below still protect it. With a cloud copy, judges can also score from anywhere with a signal.</p>
            {access.at("owner") ? (
              <div>
                <Button onClick={() => setUploading(true)}>Copy to the cloud</Button>
              </div>
            ) : null}
          </>
        )}
      </section>

      <section className="panel stack">
        <h2>Automatic backups</h2>
        {info.backupError ? <Notice kind="bad">The last backup failed. {info.backupError}</Notice> : null}
        <p>
          A complete copy is written every two minutes while marks are coming in, to <code>{info.backupDir}</code>. Last checked {ago(info.lastBackup, now)}.
        </p>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void task.run(async () => setInfo(await hub("settings", { extraBackupDir: folder ?? info.extraBackupDir ?? "" }))).then((ok) => ok && setFolder(null));
          }}
        >
          <div className="grow">
            <Field label="Also copy to this folder" hint="A OneDrive or Google Drive folder, or a USB stick. If this PC dies, that copy survives.">
              <Input value={folder ?? info.extraBackupDir ?? ""} placeholder="C:\Users\you\OneDrive\Scouts" onChange={(e) => setFolder(e.target.value)} />
            </Field>
          </div>
          <Button type="submit" disabled={task.busy || folder === null}>
            Save folder
          </Button>
          <Button disabled={task.busy} onClick={() => void task.run(async () => setInfo(await hub("backup", {})))}>
            Back up now
          </Button>
        </form>
        {!uploading ? <Problem>{task.error}</Problem> : null}
      </section>

      {uploading ? (
        <Confirm
          title="Copy to the cloud"
          action={task.busy ? "Copying…" : "Copy"}
          busy={task.busy || !cloudUrl}
          error={task.error}
          onClose={() => setUploading(false)}
          onConfirm={() => void task.run(() => hub("upload", { compId, url: cloudUrl, createKey: key })).then((ok) => {
              if (!ok) return;
              setUploading(false);
              void load();
            })}
        >
          <p className="soft">People can then sign in there with the same code, usernames and passwords.</p>
          <Field label="Cloud address">
            <Input value={cloudUrl} placeholder="https://trophybase.org" onChange={(e) => setCloudUrl(e.target.value)} />
          </Field>
          <Field label="Organiser key" hint="Leave empty if that server does not use one.">
            <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
        </Confirm>
      ) : null}
      {unlinking ? (
        <Confirm title="Disconnect from the cloud?" action="Disconnect" danger onClose={() => setUnlinking(false)} onConfirm={() => void hub("unlink", { compId }).then(() => {
              setUnlinking(false);
              void load();
            })}>
          <p>Both copies stay as they are, but marks no longer pass between them. You can connect again later.</p>
        </Confirm>
      ) : null}
    </>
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
