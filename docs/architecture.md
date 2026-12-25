# How it works

## One log, many copies

Every change is an **event**: who set which thing to what, when, and which version they were looking at. Events are never edited or deleted. Phones hold their own events; the cloud and the PC each hold all of them. Syncing means giving the other side the events it lacks, so it can be interrupted or repeated at any point without harm.

```
 phone ──┐                         ┌── phone
 phone ──┼── cloud (Worker) ◄────► PC (hub) ──┼── phone
 laptop ─┘                         └── backup files
```

The current value of a thing (a **document**, such as one mark or one activity) is worked out from its events by `foldKey` in `packages/core/src/fold.ts`:

- An event replaces the versions it names as `parents`.
- If one version is left, that is the value.
- If several are left and they differ, two people wrote without seeing each other. The newest shows, the others are kept as `alts`, and the Progress page asks a scorer to choose. Choosing writes an event with all of them as parents.

Event ids are hybrid logical clock timestamps (`hlc.ts`), so an edit always sorts after what it was based on, even from a phone with the wrong time.

## Two servers, one behaviour

The Worker (`apps/cloud` with `packages/core/src/server`) and the hub (`crates/hub`) answer the same API with the same SQLite tables. `tests/conformance.ts` runs against both. **Change them together**, along with the permission tables in `permissions.ts` and `permissions.rs`.

- **Cloud**: one Durable Object per competition. Cloudflare can rewind its storage to any moment in the last 30 days. A `Registry` object maps codes to competitions, remembers which account put each one there, and holds public templates. An `Accounts` object holds the organisers' accounts.
- **Hub**: one SQLite file per competition, with `synchronous = FULL` so that an acknowledged mark survives a power cut. The Tauri app puts windows, a menu and a tray icon around it; `cargo run -p trophybase-hub` runs it without any.

Servers check who may write what. They do not calculate scores: every device does that from the same documents with `scoring.ts`.

### Endpoints

| Path | For |
| --- | --- |
| `POST /api/comps` | Create a competition. On the website this needs an approved account. |
| `/api/account/*`, `/api/admin/*` | Organisers' accounts, only on the website. See [accounts](accounts.md). |
| `POST /api/login` | Password or badge → token |
| `POST /api/c/:id/sync` | Phones: send events, receive changed documents |
| `POST /api/c/:id/replicate` | PC and cloud: exchange raw events |
| `GET /api/c/:id/ws` | A nudge when there is something to fetch |
| `/hub/*` | The PC's own controls. Only answers requests from that PC. |

Pages never call Tauri. What only the app can do (choosing a folder, the projector window) also goes through `/hub`, which passes it to the `Shell` in `apps/desktop/src/main.rs`. `inApp` in `lib/place.ts` tells a page whether it is in the app's own window.

A sync cursor is `epoch.view.sequence`. If the epoch or sequence does not fit, the server has lost data and asks the device to send everything again. If the view differs, the person's access changed and the device starts afresh.

## On the device

`apps/web/src/lib/client.ts` writes each change to IndexedDB before anything else, then sends it. Sent events are kept, so a phone can refill a server that lost them. A service worker (`src/sw.js`) keeps the app itself, but browsers only allow that on https or localhost, which is why phones on the PC's plain address are less independent, and why handing marks over uses a link (`lib/handover.ts`).

## Access

Passwords are stored as PBKDF2-SHA-256 with 100 000 rounds, the most a Worker allows. Badges hold a random 128-bit secret. Session tokens and badge secrets are stored hashed. All of these replicate between cloud and PC, so that a sign-in works on both, but are never sent to phones. Five wrong passwords start a delay that doubles up to 15 minutes. Judges and department heads only receive marks for their own activities unless the organisers allow more.

Organisers' accounts on the website are something else: they only decide who may put a competition there. See [accounts](accounts.md). Their logic is in `accounts.ts` and `account-handler.ts` in `packages/core/src/server`, and nothing that scores depends on it.

A change that is refused (locked, frozen, not assigned) is put aside for an admin, not dropped.

Anyone sitting at the scoring PC can use its `/hub` controls, including linking and restoring. Treat that PC like the old Access file.

## Scoring rules

`scoring.ts`, in order:

1. Marks for each criterion, capped at its maximum. Panels are averaged.
2. Measured and placed activities are ranked, among all teams or within a division, and turned into points.
3. Scaled to what the activity is worth, rounded, then the sheet's own penalty comes off.
4. Trophies add points, or weigh each part as a percentage. Excused activities are left out and the rest scaled up.
5. Competition penalties come off. Ties go to the tie-breakers, then share the place.

`packages/templates/test` checks this against the stored results of Gordon Shield 2026 and Beaver Rose 2024 from the Access system: every total and place matches.
