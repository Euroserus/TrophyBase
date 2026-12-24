# Accounts and approval

Two different kinds of sign-in exist, and they stay separate:

- **Accounts** (this page) belong to organisers, on the website only. They decide who may put a competition on the server.
- **Members** of one competition (owner, admin, scorer, judge, viewer) sign in with a code and password or a QR badge. They work offline and on the scoring PC, and never need an account.

Anyone can use the desktop app on its own without an account. Creating a competition on the website, or copying one from a PC to the website, needs an account that an administrator has **approved**.

## Rules

- `status`: `pending` (new), `approved`, `blocked`. `admin` is a separate flag; only approved accounts can be admins.
- Sign in with Google, or with email and password. Google is offered only when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set.
- Emails are sent only when the `EMAIL` binding and `EMAIL_FROM` are configured (Cloudflare needs a paid plan to write to arbitrary people). Without them, an administrator makes a one-time reset link and passes it on.
- `verified` says whether the person proved they own the address: by Google, or by a link that was emailed to it. A reset link handed over by an admin does not prove it.
- **Google meets an existing account with the same address.** If that account was not verified, whoever made it never proved the address is theirs. The Google sign-in takes it over: password removed, all its sessions and linked PCs ended, `verified` set. If it was verified, Google is simply added.
- The first administrator enters the **setup key** (`SETUP_KEY`) on the account page once signed in. That approves the account and makes it admin. It keeps working later, as the way back in if every admin is lost, and wrong tries are slowed down.
- An admin cannot block, demote or delete themselves, so one always remains.
- Blocking ends all sessions and linked PCs. Competitions already on the server keep working: a block must never cost anybody their scores.
- Every admin action and setup-key use goes into a log, wrong keys too.
- Wrong tries are counted per email address and per place (one IPv4 address, or one IPv6 /64). After 5 for an email address or 20 for a place there is a wait of 30 seconds, doubling to at most 15 minutes. Twenty sign-ups, code requests or forgotten passwords in an hour from one place count the same way.
- A password link signs out every session and linked PC. Changing the password signs out the other sessions, and PCs stay linked.

## Server

Accounts live in one Durable Object, `Accounts`. Browser sessions are a random token in an `HttpOnly`, `SameSite=Lax` cookie (`__Host-tb` with `Secure` on https, `tb` on plain http for development); a linked PC sends its token as `Authorization: Bearer`, which can put competitions here, ask for the state of the account and sign itself out, and nothing else. Only hashes are stored. Requests that change something with a cookie must carry an `Origin` equal to the site's own.

Types are in `packages/core/src/account.ts`. Errors look like everywhere else: `{ error, message }`, with a message fit to show.

| Request | Body → answer |
| --- | --- |
| `GET /api/account` | → `AccountState` (never an error; `account` is null when signed out) |
| `POST /api/account/signup` | `{ name, email, password, about }` → `AccountState`, signed in, `pending` |
| `POST /api/account/signin` | `{ email, password }` → `AccountState` |
| `POST /api/account/signout` | → `{ ok }` |
| `GET /api/account/google/start?next=/path` | redirect to Google |
| `GET /api/account/google/callback` | redirect to `next`, or to `/account?error=google`, or `/account?error=blocked` |
| `POST /api/account/profile` | `{ name, about }` → `AccountState` |
| `POST /api/account/password` | `{ current?, password }` → `AccountState`. `current` is needed when there is a password. Ends other sessions. |
| `POST /api/account/forgot` | `{ email }` → `{ ok }` whether or not it exists. Only when `methods.mail`. |
| `POST /api/account/reset` | `{ token, password }` → `AccountState`, signed in |
| `POST /api/account/verify` | `{ token }` → `AccountState`. Only while signed in to that account, else 401 `signed-out`: a stranger who signed up with your address must not become verified because you clicked the link. |
| `POST /api/account/setup` | `{ key }` → `AccountState`, now admin |
| `GET /api/account/comps` | → `OnlineComp[]` this account created |
| `POST /api/account/comps/:id/open` | → `Session` as the competition's owner |
| `POST /api/account/device/start` | `{ label }` → `DeviceStart`. No sign-in needed: a PC calls this. |
| `POST /api/account/device/poll` | `{ deviceCode }` → `DevicePoll` |
| `GET /api/account/device?code=ABCD-EFGH` | → `{ label, createdAt }` for the confirmation page |
| `POST /api/account/device/confirm` | `{ userCode, allow }` → `{ ok }` |
| `GET /api/account/devices` | → `LinkedDevice[]` |
| `POST /api/account/devices/:id/remove` | → `{ ok }` |
| `GET /api/admin/accounts` | → `AdminAccount[]` |
| `POST /api/admin/accounts/:id` | `{ status?, admin? }` → `AdminAccount` |
| `POST /api/admin/accounts/:id/reset-link` | → `{ url, expiresAt }` |
| `POST /api/admin/accounts/:id/delete` | → `{ ok }`. Their competitions stay, without an account. |
| `GET /api/admin/comps` | → `AdminComp[]` |
| `POST /api/admin/comps/:id/delete` | `{ code }`, which must match → `{ ok }`. Permanent. |
| `GET /api/admin/log` | → `AdminLogEntry[]`, newest first |

`POST /api/comps` and `POST /api/adopt` need an approved account (cookie, or bearer token from a linked PC). Otherwise 401 `account-needed`, 403 `not-approved` or 403 `blocked`. The old `createKey` is gone. `Health.accountNeeded` replaces `createKeyNeeded`.

`GET /api/download/windows` and `/api/download/mac` redirect to the newest installer on GitHub, or to the releases page when GitHub cannot be asked.

## Scoring PC

The app cannot show Google's sign-in inside its own window (Google refuses), so it links like a TV does: it shows a short code, opens the browser at `/link?code=…`, and waits.

| Request | Body → answer |
| --- | --- |
| `GET /hub/account` | → `HubAccount` |
| `POST /hub/account/start` | `{ url }` → `HubAccount`, with `waiting` set; the hub opens the browser and polls |
| `POST /hub/account/signout` | → `HubAccount` |
| `POST /hub/upload` | `{ compId, url }`, using the linked account → `{ ok }` |

The hub adds `<meta name="tb-server" content="hub">` to the page it serves, so the app knows at once, and offline, that it runs on a scoring PC and not on the website.

## Pages

`/` is the public homepage on the website, and goes to `/app` on a scoring PC or in the installed app. `/app` is the start page: your competitions, join, create. `/account`, `/reset?token=`, `/verify?token=`, `/link?code=` and `/admin` exist on the website.
