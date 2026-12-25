import { useCallback, useEffect, useState, type ReactNode } from "react";
import { siteName } from "../lib/account.ts";
import { hub, pickFolder, type HubDevice, type HubInfo } from "../lib/api.ts";
import { ago, plural } from "../lib/format.ts";
import { useNow, useTask } from "../lib/hooks.ts";
import { inApp } from "../lib/place.ts";
import { Button, Field, Input, Notice, Problem, Qr } from "../ui.tsx";
import "./account.css";

/** What the scoring PC says about itself, asked again every few seconds. Null until it has answered. */
export function useHubInfo(): { info: HubInfo | null; setInfo: (i: HubInfo) => void; load: () => Promise<void>; lost: boolean } {
  const [info, setInfo] = useState<HubInfo | null>(null);
  const [lost, setLost] = useState(false);
  const load = useCallback(
    () =>
      hub("info").then(
        (i) => (setInfo(i), setLost(false)),
        () => setLost(true),
      ),
    [],
  );
  useEffect(() => {
    void load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);
  return { info, setInfo, load, lost };
}

/** The first thing organisers see on the scoring PC: is everything all right, and how do phones get in? The competitions go in between. */
export function PcOverview({ children }: { children: ReactNode }) {
  const { info, setInfo, lost } = useHubInfo();
  const devices = info?.comps.flatMap((c) => c.devices.filter((d) => !d.here).map((d) => ({ ...d, code: c.code }))) ?? [];
  const only = info?.comps.length === 1 ? info.comps[0] : null;
  return (
    <>
      {lost ? <Notice kind="bad">The scoring PC's server does not answer. Quit TrophyBase and open it again. Marks that were saved are safe.</Notice> : null}
      {info ? <State info={info} online={devices.filter((d) => d.online).length} /> : null}
      {children}
      {info ? (
        <>
          <div className="pc-cols">
            <PhoneAddress addresses={info.addresses} path={only ? `/join/${only.code}` : "/app"} />
            <Devices devices={devices} several={info.comps.length > 1} />
          </div>
          <Backups info={info} onChange={setInfo} />
        </>
      ) : null}
    </>
  );
}

function State({ info, online }: { info: HubInfo; online: number }) {
  const now = useNow(5000);
  const linked = info.comps.filter((c) => c.cloud);
  const trouble = linked.find((c) => c.cloud!.error);
  const behind = linked.some((c) => !c.cloud!.upToDate);
  return (
    <dl className="pc-state" aria-label="Scoring PC">
      <div className={info.addresses.length ? "is-good" : "is-warn"}>
        <dt>Phones</dt>
        <dd>
          <strong>{info.addresses.length ? `${online} connected` : "No network"}</strong>
          <span>{info.addresses.length ? "This PC is ready for them" : "Join a Wi-Fi network or switch on the hotspot"}</span>
        </dd>
      </div>
      <div className={info.backupError ? "is-bad" : info.lastBackup ? "is-good" : ""}>
        <dt>Backups</dt>
        <dd>
          <strong>{info.backupError ? "Failed" : info.lastBackup ? "Up to date" : "Not yet"}</strong>
          <span>{info.lastBackup ? `Checked ${ago(info.lastBackup, now)}` : "The first one follows within two minutes"}</span>
        </dd>
      </div>
      <div className={trouble ? "is-warn" : linked.length ? (behind ? "" : "is-good") : ""}>
        <dt>Website</dt>
        <dd>
          <strong>{trouble ? "Not in step" : !linked.length ? "Not used" : behind ? "Copying…" : "In step"}</strong>
          <span>
            {trouble
              ? `${trouble.code}: last in step ${ago(trouble.cloud!.lastOk, now)}`
              : linked.length
                ? `${linked.map((c) => c.code).join(", ")} on ${[...new Set(linked.map((c) => siteName(c.cloud!.url)))].join(", ")}`
                : "Everything stays on this PC"}
          </span>
        </dd>
      </div>
    </dl>
  );
}

export function PhoneAddress({ addresses, path }: { addresses: string[]; path: string }) {
  const [picked, setPicked] = useState(0);
  const at = Math.min(picked, addresses.length - 1);
  const address = addresses[at];
  return (
    <section className="panel stack">
      <h2>Phones at the venue</h2>
      {address ? (
        <div className="row" style={{ alignItems: "flex-start", gap: "1.25rem" }}>
          <Qr text={address + path} size={170} />
          <div className="stack-s ac-room">
            <p>Phones on the same Wi-Fi, or on this PC's hotspot, can score without internet. Scan this, or open:</p>
            <strong className="ac-url" style={{ fontSize: "1.25rem" }}>{address}</strong>
            {addresses.length > 1 ? (
              <Button className="btn-small" onClick={() => setPicked((at + 1) % addresses.length)}>
                Not working? Try another address ({at + 1} of {addresses.length})
              </Button>
            ) : null}
            <p className="small soft">Opened this way, a phone has to stay in range of this PC to open the app again. Judges who walk further should sign in on the cloud address before the event instead: that copy opens anywhere.</p>
          </div>
        </div>
      ) : (
        <Notice kind="warn">This PC is not on any network. Join a Wi-Fi network or switch on its mobile hotspot.</Notice>
      )}
    </section>
  );
}

function Devices({ devices, several }: { devices: (HubDevice & { code: string })[]; several: boolean }) {
  const now = useNow(5000);
  const online = devices.filter((d) => d.online).length;
  return (
    <section className="panel stack">
      <h2>Devices</h2>
      {devices.length ? (
        <ul className="ac-rows pc-devices">
          {devices
            .sort((a, b) => Number(b.online) - Number(a.online) || b.seen - a.seen)
            .map((d, i) => (
              <li key={i}>
                <span className="ac-main">
                  <strong>{d.name}</strong>
                  <span>{several ? `${d.kind}, ${d.code}` : d.kind}</span>
                </span>
                {d.online ? <span className="tag tag-good">Connected</span> : <span className="small soft">{ago(d.seen, now)}</span>}
              </li>
            ))}
        </ul>
      ) : (
        <p className="soft">Phones and other computers show up here once somebody signs in on them.</p>
      )}
      {devices.length > online ? <p className="small soft">A phone that is not connected keeps its marks and sends them when it is back.</p> : null}
    </section>
  );
}

export function Backups({ info, onChange }: { info: HubInfo; onChange: (i: HubInfo) => void }) {
  const now = useNow();
  const [folder, setFolder] = useState<string | null>(null);
  const task = useTask();
  const save = (extraBackupDir: string) => task.run(async () => onChange(await hub("settings", { extraBackupDir }))).then((ok) => ok && setFolder(null));
  return (
    <section className="panel stack">
      <h2>Automatic backups</h2>
      {info.backupError ? <Notice kind="bad">The last backup failed. {info.backupError}</Notice> : null}
      <p>
        A complete copy is written every two minutes while marks are coming in, to <code className="ac-url">{info.backupDir}</code>. Last checked {ago(info.lastBackup, now)}.
      </p>
      <form
        className="row"
        style={{ alignItems: "flex-end" }}
        onSubmit={(e) => {
          e.preventDefault();
          void save(folder ?? info.extraBackupDir ?? "");
        }}
      >
        <div className="ac-room">
          <Field label="Also copy to this folder">
            <Input value={folder ?? info.extraBackupDir ?? ""} placeholder="C:\Users\you\OneDrive\Scouts" onChange={(e) => setFolder(e.target.value)} />
          </Field>
        </div>
        {inApp ? (
          <Button
            disabled={task.busy}
            onClick={async () => {
              let chosen: string | null = null;
              const ok = await task.run(async () => void (chosen = await pickFolder()));
              if (ok && chosen) {
                setFolder(chosen); // stays in the box when it cannot be used
                await save(chosen);
              }
            }}
          >
            Choose…
          </Button>
        ) : null}
        <Button type="submit" disabled={task.busy || folder === null}>
          Save folder
        </Button>
        <Button disabled={task.busy} onClick={() => void task.run(async () => onChange(await hub("backup", {})))}>
          Back up now
        </Button>
      </form>
      <p className="small soft">A OneDrive or Google Drive folder, or a USB stick. If this PC dies, that copy survives.</p>
      <Problem>{task.error}</Problem>
    </section>
  );
}
