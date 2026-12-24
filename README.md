# TrophyBase

**[Download for Windows or Mac](https://github.com/Euroserus/TrophyBase/releases/latest)**

Scoring for Scout competitions, built to replace the old Access database. Marks are saved on whatever device they are typed on first, and travel to the others whenever there is a connection.

It runs in two places, and either one is enough on its own:

- **The website**, [trophybase.org](https://trophybase.org), on Cloudflare. Everything works here, including setting up a whole competition. Phones can install it and score with no signal.
- **The desktop app** for Windows and Mac. It runs a competition with no internet at all, serves phones on the venue Wi-Fi, writes backup files, and stays in step with the website when it can.

Planning a weekend? Read the [event guide](docs/event-guide.md). Changing the code? Read [how it works](docs/architecture.md).

## Try it

You need [Node 24](https://nodejs.org) and, for the desktop app, [Rust](https://rustup.rs).

```
npm install
npm run desktop          the desktop app, in development
npm run cloud:dev        the website, on this PC only
```

`npm run desktop:build` makes the installer in `target/release/bundle`.

## Release a new version

```
npm run release 0.2.0
```

This sets the version and pushes a tag. GitHub then builds the Windows and Mac apps and publishes them (without the Mac app if GitHub has no Mac free) under [Releases](https://github.com/Euroserus/TrophyBase/releases/latest). Installed copies check there when they start and offer the update; nothing installs without a yes. The website is separate: run `npm run cloud:deploy` for that.

Updates are signed. The private key is in the repository secrets and in `~/.tauri/trophybase.key` on the PC that made it. **Keep a copy somewhere safe**: without it, installed copies refuse every future update and have to be reinstalled by hand.

## Put it on Cloudflare

```
npm run cloud:deploy
```

The first time, a browser opens to sign in to Cloudflare. This sign-in is kept apart from any other on the PC. Run the same command again to update the site; `npm run cloud:login` switches to another account.

Putting a competition on the website needs an account that an administrator approved ([how accounts work](docs/accounts.md)). Judges and the desktop app on its own never need one. To become the first administrator, sign up on `/account` and enter the **setup key** that the deployment prints (also in `local/cloudflare/setup-key.txt`). Then approve the others on `/admin`. Keep the key safe: whoever has it can become an administrator.

To decide who the main administrators are, put their email addresses in `local/cloudflare/admins.txt` before you deploy. They only have to sign in with Google (or enter the setup key once), nobody can remove them, and only they can make others administrators.

Optional:

- **Google sign-in.** In the [Google console](https://console.cloud.google.com/auth/clients), make an OAuth client of the type "Web application" with the redirect address `https://trophybase.org/api/account/google/callback`. Save the JSON file it offers as `local/cloudflare/google.json` and deploy again.
- **Emails** for confirming addresses and forgotten passwords. This needs the Workers paid plan and Email Sending switched on for the domain. Then remove the `//` before `send_email` and `vars` in `apps/cloud/wrangler.jsonc`, put your sender address there, and deploy again. Without emails, an administrator makes a password link and passes it on.

The free plan allows 100 000 database writes a day and each mark uses about five, so it covers roughly 20 000 marks a day. A Gordon Shield with 40 teams adds up to about 9 000 marks. If the limit is reached, the website stops until midnight UTC. Phones and the desktop app keep working and catch up afterwards, but for a big weekend the paid plan (from 5 USD a month) removes the worry.

## Tests

```
npm test                 scoring rules, sync, templates, and results of two real past competitions
npm run test:cloud       how a server must behave, against the Cloudflare Worker
npm run test:hub         the same tests against the desktop app's server
npm run test:accounts    signing in, approval, administrators, and what must be refused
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

## Licence

[MIT](LICENSE): use it, change it and share it, as long as the licence text stays with it.
