import { useCallback, useEffect, useState, type ReactNode } from "react";
import { siteName } from "../lib/account.ts";
import { hub, pickFolder, type HubDevice, type HubInfo } from "../lib/api.ts";
import { ago, plural } from "../lib/format.ts";
import { useNow, useTask } from "../lib/hooks.ts";
import { inApp } from "../lib/place.ts";
import { Button, Field, Icon, Input, Notice, Problem, Qr, type IconName } from "../ui.tsx";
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
  const [shown, setShown] = useState<Part | null>(null);
  // Nothing to look after yet: somebody new should only see how to begin.
  const tiles = info?.comps.length ? info : null;
  return (
    <>
      {lost ? <Notice kind="bad">The scoring PC's server does not answer. Quit TrophyBase and open it again. Marks that were saved are safe.</Notice> : null}
      {tiles ? <State info={tiles} online={devices.filter((d) => d.online).length} known={devices.length} shown={shown} onShow={(p) => setShown(p === shown ? null : p)} /> : null}
      {tiles && shown === "phones" ? (
        <div className="pc-cols">
          <section className="panel stack">
            <h2>Phones at the venue</h2>
            <PhoneAddress addresses={tiles.addresses} path={only ? `/join/${only.code}` : "/app"} />
          </section>
          <Devices devices={devices} several={tiles.comps.length > 1} />
        </div>
      ) : null}
      {tiles && shown === "backups" ? (
        <section className="panel stack">
          <h2>Automatic backups</h2>
          <Backups info={tiles} onChange={setInfo} />
        </section>
      ) : null}
      {tiles && shown === "website" ? <Website info={tiles} /> : null}
      {children}
    </>
  );
}

type Part = "phones" | "backups" | "website";

/** Three tiles that say how things are. Each opens what belongs to it. */
function State({ info, online, known, shown, onShow }: { info: HubInfo; online: number; known: number; shown: Part | null; onShow: (p: Part) => void }) {
  const now = useNow(5000);
  const linked = info.comps.filter((c) => c.cloud);
  const trouble = linked.find((c) => c.cloud!.error);
  const behind = linked.some((c) => !c.cloud!.upToDate);
  const tile = (part: Part, icon: IconName, title: string, text: string, state: "good" | "warn" | "bad" | "") => (
    <button type="button" className={`pc-tile ${state ? `is-${state}` : ""}`} aria-expanded={shown === part} onClick={() => onShow(part)}>
      <Icon name={icon} />
      <span>
        <strong>{title}</strong>
        <span>{text}</span>
      </span>
      <Icon name="open" />
    </button>
  );
  return (
    <div className="pc-state" role="group" aria-label="Scoring PC">
      {/* Many competitions never use phones, so having none is not a fault. */}
      {info.addresses.length || !known
        ? tile("phones", "phone", "Phones", known ? `${online} connected` : "Optional, none connected", online ? "good" : "")
        : tile("phones", "phone", "Phones", "This PC has lost its network", "warn")}
      {info.backupError
        ? tile("backups", "backup", "Backups", "The last one failed", "bad")
        : tile("backups", "backup", "Backups", info.lastBackup ? `Checked ${ago(info.lastBackup, now)}` : "The first follows shortly", info.lastBackup ? "good" : "")}
      {trouble
        ? tile("website", "offline", "Website", `Not in step. Last: ${ago(trouble.cloud!.lastOk, now)}`, "warn")
        : linked.length
          ? tile("website", behind ? "sending" : "synced", "Website", behind ? "Copying…" : "In step", behind ? "" : "good")
          : tile("website", "cloud", "Website", "Optional, not used", "")}
    </div>
  );
}

function Website({ info }: { info: HubInfo }) {
  const now = useNow(5000);
  return (
    <section className="panel stack">
      <h2>Website</h2>
      <p className="soft">With a copy on the website, judges can score from anywhere with a signal, and there is one more copy of every mark.</p>
      <ul className="ac-rows">
        {info.comps.map((c) => (
          <li key={c.id}>
            <span className="ac-main">
              <strong>{c.name}</strong>
              <span>{!c.cloud ? "Only on this PC" : c.cloud.error ? `${c.cloud.error} Last in step ${ago(c.cloud.lastOk, now)}.` : `On ${siteName(c.cloud.url)}`}</span>
            </span>
            {!c.cloud ? null : c.cloud.error ? (
              <span className="tag tag-warn">
                <Icon name="offline" /> Not in step
              </span>
            ) : (
              <span className="tag tag-good">
                <Icon name="synced" /> {c.cloud.upToDate ? "In step" : "Copying"}
              </span>
            )}
          </li>
        ))}
      </ul>
      {info.comps.some((c) => !c.cloud) ? <p>To put one on the website, open it below and choose Backup, then Cloud copy.</p> : null}
    </section>
  );
}

export function PhoneAddress({ addresses, path }: { addresses: string[]; path: string }) {
  const [picked, setPicked] = useState(0);
  const at = Math.min(picked, addresses.length - 1);
  const address = addresses[at];
  return (
    <>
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
    </>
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
                <Icon name={/PC|Mac|book/.test(d.kind) ? "pc" : "phone"} />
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
    <>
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
            icon="file"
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
        {folder !== null ? (
          <Button type="submit" icon="save" disabled={task.busy}>
            Save folder
          </Button>
        ) : null}
        <Button icon="backup" disabled={task.busy} onClick={() => void task.run(async () => onChange(await hub("backup", {})))}>
          Back up now
        </Button>
      </form>
      <p className="small soft">A OneDrive or Google Drive folder, or a USB stick. If this PC dies, that copy survives.</p>
      <Problem>{task.error}</Problem>
    </>
  );
}
