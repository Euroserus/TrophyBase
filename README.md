# TrophyBase

Scoring for Scout competitions, built to replace the old Access database. Marks are saved on whatever device they are typed on first, and travel to the others whenever there is a connection.

It runs in two places, and either one is enough on its own:

- **The website**, on Cloudflare. Everything works here, including setting up a whole competition. Phones can install it and score with no signal.
- **The desktop app** for Windows and Mac. It runs a competition with no internet at all, serves phones on the venue Wi-Fi, writes backup files, and stays in step with the website when it can.

Planning a weekend? Read the [event guide](docs/event-guide.md). Changing the code? Read [how it works](docs/architecture.md).

## Try it

You need [Node 24](https://nodejs.org) and, for the desktop app, [Rust](https://rustup.rs).

```
npm install
npm run desktop          the desktop app, in development
npm run cloud:dev        the website, on this PC only
```

`npm run desktop:build` makes the installer in `target/release/bundle`. A Mac installer has to be built on a Mac: the **Desktop apps** workflow in `.github/workflows` does both on GitHub.

## Put it on Cloudflare

```
cd apps/cloud
npx wrangler login
npx wrangler secret put CREATE_KEY     choose an organiser key
cd ../..
npm run cloud:deploy
```

The last command prints the address. Set the organiser key: without one, anybody who finds the site can create competitions on it. Judges never need it.

The free plan allows 100 000 database writes a day and each mark uses about five, so it covers roughly 20 000 marks a day. A Gordon Shield with 40 teams adds up to about 9 000 marks. If the limit is reached, the website stops until midnight UTC. Phones and the desktop app keep working and catch up afterwards, but for a big weekend the paid plan (from 5 USD a month) removes the worry.

## Tests

```
npm test                 scoring rules, sync, templates, and results of two real past competitions
npm run test:cloud       how a server must behave, against the Cloudflare Worker
npm run test:hub         the same tests against the desktop app's server
npm run test:disaster    dead internet, a killed PC, a wiped server, restoring backups
npm run test:e2e         the real app in real browsers (add "-- webkit" for Safari's engine)
node tests/desktop.mjs   the built Windows app
```

The browser tests need `npm run build` first, and use Microsoft Edge on Windows.

## Where things are

| Folder | What |
| --- | --- |
| `packages/core` | Scoring, sync and permission rules, and the server logic used by the Worker |
| `packages/templates` | Built-in competitions, as plain text mark sheets |
| `apps/web` | The app people see, on every device |
| `apps/cloud` | The Cloudflare Worker |
| `crates/hub` | The desktop app's server, in Rust |
| `apps/desktop` | The Tauri window around it |
| `tools` | Access export, icons |
