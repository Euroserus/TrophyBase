import { MIN_ACCOUNT_PASSWORD, type Account, type AdminAccount, type LinkedDevice, type OnlineComp } from "@trophybase/core";
import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Link, Redirect, useLocation, useSearch } from "wouter";
import { accountCall, appDownload, changeAccount, openOnline, refreshAccount, safeNext, signOut, tidyUserCode, useAccount, useLoad, type AccountView } from "../lib/account.ts";
import { ago, plural } from "../lib/format.ts";
import { useTask } from "../lib/hooks.ts";
import { Button, Confirm, Field, Fold, Input, Notice, PageHead, Problem, Section, Textarea } from "../ui.tsx";
import "./account.css";

/* Shared pieces */

export function AccountTop({ children }: { children?: ReactNode }) {
  return (
    <header className="bar">
      <div className="bar-in ac-bar">
        <Link href="/app" className="ac-brand">
          <img src="/icon.svg" alt="" width="28" height="28" />
          TrophyBase
        </Link>
        {children}
      </div>
    </header>
  );
}

function CardPage({ children }: { children: ReactNode }) {
  return (
    <>
      <AccountTop />
      <main className="ac-card-page">{children}</main>
    </>
  );
}

/** Shown while the account is unknown, or when it cannot be asked for. Null when it is known. */
export function accountMissing(view: AccountView): ReactNode {
  if (view.phase === "ready") return null;
  if (view.phase === "off") return <Redirect to="/app" replace />;
  if (view.phase === "loading") return <main className="ac-wait">One moment…</main>;
  return (
    <CardPage>
      <div className="ac-card">
        <h1>No connection to the website</h1>
        <p className="soft">Your account needs the internet. Competitions on this device still open and score without it.</p>
        <Button kind="main" onClick={() => void refreshAccount()}>
          Try again
        </Button>
        <Link className="ac-link" href="/app">
          Go to your competitions
        </Link>
      </div>
    </CardPage>
  );
}

const GoogleG = () => (
  <svg viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);

function PasswordField({ label, hint, error, aside, ...rest }: { label: string; hint?: ReactNode; error?: string | null; aside?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false);
  const id = useId();
  return (
    <div className="field">
      <span className="ac-label">
        <label className="field-label" htmlFor={id}>
          {label}
        </label>
        {aside}
      </span>
      <span className="ac-pass">
        <input id={id} className="input" type={shown ? "text" : "password"} autoCapitalize="none" spellCheck={false} aria-invalid={!!error} aria-describedby={hint || error ? `${id}-more` : undefined} {...rest} />
        <button type="button" aria-pressed={shown} aria-label={shown ? "Hide what is typed" : "Show what is typed"} onClick={() => setShown(!shown)}>
          {shown ? "Hide" : "Show"}
        </button>
      </span>
      {error || hint ? (
        <span id={`${id}-more`} className={error ? "field-error" : "field-hint"}>
          {error ?? hint}
        </span>
      ) : null}
    </div>
  );
}

const tooShort = (password: string) => (password.length < MIN_ACCOUNT_PASSWORD ? `Use at least ${MIN_ACCOUNT_PASSWORD} characters.` : null);
const ABOUT = "Which group are you with, and what will you run?";

function JudgeCode() {
  const [code, setCode] = useState("");
  const [, go] = useLocation();
  return (
    <form
      className="ac-aside"
      onSubmit={(e) => {
        e.preventDefault();
        if (code.length >= 3) go(`/join/${code.toUpperCase()}`);
      }}
    >
      <p className="small soft">Judging or scoring? You do not need an account. Scan your badge, or enter the competition code.</p>
      <div className="ac-inline">
        <Input aria-label="Competition code" placeholder="Competition code" autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={12} value={code} onChange={(e) => setCode(e.target.value.replace(/[^a-z0-9]/gi, "").toUpperCase())} />
        <Button type="submit" disabled={code.length < 3}>
          Join
        </Button>
      </div>
    </form>
  );
}

/* Signing in */

type Mode = "in" | "new" | "forgot";

/** Where to go is kept while Google has the page, because a failure there comes back without it. */
const NEXT = "tb:next";
const rememberNext = (next: string | null) => {
  try {
    if (next) sessionStorage.setItem(NEXT, next);
    else sessionStorage.removeItem(NEXT);
  } catch {}
};
const rememberedNext = () => {
  try {
    return sessionStorage.getItem(NEXT);
  } catch {
    return null;
  }
};

function SignIn({ methods, next, start = "in", problem, title, children }: { methods: AccountView["methods"]; next: string | null; start?: Mode; problem?: string | null; title?: string; children?: ReactNode }) {
  const [mode, setMode] = useState<Mode>(start);
  const [form, setForm] = useState({ name: "", email: "", password: "", about: "" });
  const [tried, setTried] = useState(false);
  const [mailed, setMailed] = useState(false);
  const task = useTask();
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  const turn = (m: Mode) => {
    setMode(m);
    setTried(false);
    setMailed(false);
    task.clear();
  };
  const making = mode === "new";
  const problems = {
    name: making && !form.name.trim() ? "Fill in your name." : null,
    email: /^\S+@\S+\.\S+$/.test(form.email.trim()) ? null : "Fill in your email address, like name@example.org.",
    password: mode === "forgot" ? null : making ? tooShort(form.password) : form.password ? null : "Fill in your password.",
    about: making && !form.about.trim() ? "A few words, so that the administrator knows who you are." : null,
  };
  const shown = tried ? problems : { name: null, email: null, password: null, about: null };
  const submit = () => {
    setTried(true);
    if (Object.values(problems).some(Boolean)) return;
    const email = form.email.trim();
    void task.run(async () => {
      if (mode === "forgot") {
        await accountCall("account/forgot", { email });
        setMailed(true);
      } else if (making) await changeAccount("signup", { name: form.name.trim(), email, password: form.password, about: form.about.trim() });
      else await changeAccount("signin", { email, password: form.password });
    });
  };
  const email = (
    <Field label="Email" error={shown.email}>
      <Input type="email" autoComplete={making ? "email" : "username"} inputMode="email" autoCapitalize="none" spellCheck={false} value={form.email} onChange={(e) => set({ email: e.target.value })} />
    </Field>
  );
  const google = methods.google ? (
    <a className="ac-google" href={`/api/account/google/start?next=${encodeURIComponent(next ?? "/account")}`} onClick={() => rememberNext(next)}>
      <GoogleG />
      Continue with Google
    </a>
  ) : null;

  if (mode === "forgot")
    return (
      <div className="ac-card">
        <h1>Forgotten password</h1>
        {mailed ? (
          <Notice kind="good">If there is an account for {form.email.trim()}, a link to set a new password is on its way. Look in the spam folder too.</Notice>
        ) : methods.mail ? (
          <form
            noValidate
            className="ac-form"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <p className="soft">We send you a link to set a new one.</p>
            {email}
            <Problem>{task.error}</Problem>
            <Button kind="main" type="submit" disabled={task.busy}>
              {task.busy ? "Sending…" : "Send me a link"}
            </Button>
          </form>
        ) : (
          <>
            <p>Ask the administrator who approved you for a reset link. They can make one that lets you set a new password.</p>
            {google ? (
              <>
                <p className="soft">If your address is a Google account, you can also sign in with that. It opens the same TrophyBase account.</p>
                {google}
              </>
            ) : null}
          </>
        )}
        <button type="button" className="ac-link" onClick={() => turn("in")}>
          Back to sign in
        </button>
      </div>
    );

  return (
    <>
      <div className="ac-card">
        <div className="stack-s">
          <h1>{making ? "Create an account" : (title ?? "Sign in")}</h1>
          {children ?? <p className="soft">{making ? "To put competitions online. An administrator approves each new account." : "For organisers who put competitions online."}</p>}
        </div>
        {tried ? null : <Problem>{problem}</Problem>}
        {google ? (
          <>
            {google}
            <div className="ac-or">or with your email address</div>
          </>
        ) : null}
        <form
          key={mode}
          noValidate
          className="ac-form"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {making ? (
            <Field label="Your name" error={shown.name}>
              <Input autoComplete="name" value={form.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
          ) : null}
          {email}
          <PasswordField
            label="Password"
            autoComplete={making ? "new-password" : "current-password"}
            hint={making ? `At least ${MIN_ACCOUNT_PASSWORD} characters.` : undefined}
            error={shown.password}
            value={form.password}
            onChange={(e) => set({ password: e.target.value })}
          />
          {making ? (
            <Field label={ABOUT} hint="An administrator reads this to recognise you." error={shown.about}>
              <Textarea rows={2} maxLength={300} placeholder="1st Durbanville, the Kon-Tiki raft competition" value={form.about} onChange={(e) => set({ about: e.target.value })} />
            </Field>
          ) : null}
          <Problem>{task.error}</Problem>
          <Button kind="main" type="submit" disabled={task.busy}>
            {making ? (task.busy ? "Creating…" : "Create account") : task.busy ? "Signing in…" : "Sign in"}
          </Button>
          {making ? null : (
            <button type="button" className="ac-link small" onClick={() => turn("forgot")}>
              Forgotten your password?
            </button>
          )}
        </form>
      </div>
      <p className="ac-swap">
        {making ? "Already have an account? " : "New here? "}
        <button type="button" className="ac-link" onClick={() => turn(making ? "in" : "new")}>
          {making ? "Sign in" : "Create an account"}
        </button>
      </p>
    </>
  );
}

/* The account page */

export function AccountPage() {
  const view = useAccount();
  const search = new URLSearchParams(useSearch());
  const error = search.get("error");
  const next = safeNext(search.get("next") ?? (error ? rememberedNext() : null));
  const [, go] = useLocation();
  const { account } = view;
  useEffect(() => {
    if (!account) return;
    rememberNext(null);
    if (next) go(next, { replace: true });
  }, [account, next]);
  const missing = accountMissing(view);
  if (missing) return missing;
  if (account && next) return null;
  if (!account)
    return (
      <CardPage>
        <SignIn methods={view.methods} next={next} start={search.has("create") ? "new" : "in"} problem={error === "blocked" ? "This account is blocked. Speak to the administrator." : error ? "Signing in with Google did not work. Try again, or use your email address." : null} />
        <JudgeCode />
      </CardPage>
    );
  return <Mine account={account} {...view.methods} />;
}

function Mine({ account, google, mail }: { account: Account; google: boolean; mail: boolean }) {
  const task = useTask();
  return (
    <>
      <AccountTop>
        <Button icon="signOut" className="ac-ghost" disabled={task.busy} onClick={() => void task.run(signOut)}>
          Sign out
        </Button>
      </AccountTop>
      <main className="page ac-page">
        <PageHead title={account.name}>{account.email}</PageHead>
        <Problem>{task.error}</Problem>
        {account.admin ? <AdminDoor /> : null}
        {account.status === "pending" ? <Pending account={account} mail={mail} /> : null}
        {account.status === "blocked" ? (
          <section className="panel stack-s ac-state ac-state-blocked">
            <h2>This account is blocked</h2>
            <p>You cannot put new competitions online. Competitions that are already online keep working, and so does the app on your own PC. If you think this is a mistake, speak to the administrator.</p>
          </section>
        ) : null}
        {account.status === "approved" ? <Comps /> : null}
        <Fold icon="user" title="Your details" status="Name, password and linked PCs" open={account.status === "pending"}>
        <div className="sections">
          <Profile account={account} hint={mail ? "Open the link we sent you to confirm it is yours." : google ? "Not confirmed. If you continue with Google, that takes the place of your password." : "Not confirmed."} />
          <Password account={account} />
          <Devices />
        </div>
        </Fold>
        {account.admin ? null : <SetupKey />}
      </main>
    </>
  );
}

function AdminDoor() {
  const { data } = useLoad<AdminAccount[]>("admin/accounts");
  const due = data?.filter((a) => a.status === "pending").length ?? 0;
  return (
    <section className="panel ac-head">
      <div>
        <h2>Administration</h2>
        <p className="soft">{data ? (due ? `${plural(due, "person is", "people are")} waiting for approval.` : "Nobody is waiting for approval.") : "You approve who may put competitions online."}</p>
      </div>
      <Link className={`btn ${due ? "btn-main" : ""}`} href="/admin">
        {due ? "Review" : "Open"}
      </Link>
    </section>
  );
}

function Pending({ account, mail }: { account: Account; mail: boolean }) {
  const task = useTask();
  return (
    <section className="panel stack ac-state ac-state-pending">
      <div className="ac-head">
        <h2>Waiting for approval</h2>
        <Button disabled={task.busy} onClick={() => void task.run(refreshAccount)}>
          {task.busy ? "Checking…" : "Check again"}
        </Button>
      </div>
      <p>An administrator looks at every new account and approves the people they know. After that you can put competitions online from here.{account.about ? " There is nothing more you have to do." : " It helps to say who you are."}</p>
      {account.about ? null : <Introduce account={account} />}
      {!account.verified && mail ? <p className="soft">We sent a link to {account.email}. Opening it shows that the address is yours, which makes approving you easier.</p> : null}
      <div>
        <h3>What already works</h3>
        <ul className="ac-rows" style={{ marginTop: ".5rem" }}>
          <li>
            <p className="ac-main">
              <strong>Run a competition on your own PC</strong>
              <span>The desktop app needs no account and no internet. You can copy the competition online later.</span>
            </p>
            <a className="btn" href={appDownload}>
              Get the app
            </a>
          </li>
          <li>
            <p className="ac-main">
              <strong>Judge or score for somebody else</strong>
              <span>Use the badge or code you get from the organiser.</span>
            </p>
            <Link className="btn" href="/app">
              Enter a code
            </Link>
          </li>
        </ul>
      </div>
    </section>
  );
}

/** Somebody who came in through Google was never asked. */
function Introduce({ account }: { account: Account }) {
  const [about, setAbout] = useState("");
  const task = useTask();
  return (
    <form
      className="ac-form"
      onSubmit={(e) => {
        e.preventDefault();
        void task.run(() => changeAccount("profile", { name: account.name, about: about.trim() }));
      }}
    >
      <Field label={ABOUT} hint="An administrator reads this to recognise you.">
        <Textarea required rows={2} maxLength={300} placeholder="1st Durbanville, the Kon-Tiki raft competition" value={about} onChange={(e) => setAbout(e.target.value)} />
      </Field>
      <Problem>{task.error}</Problem>
      <div>
        <Button kind="main" type="submit" disabled={task.busy || !about.trim()}>
          Tell the administrator
        </Button>
      </div>
    </form>
  );
}

function Comps() {
  const { data: list, error } = useLoad<OnlineComp[]>("account/comps");
  const [, go] = useLocation();
  const [opening, setOpening] = useState<string | null>(null);
  const task = useTask();
  const open = (c: OnlineComp) => {
    setOpening(c.id);
    void task.run(async () => {
      const saved = await openOnline(c);
      go(`/c/${encodeURIComponent(saved.sid)}/`);
    });
  };
  return (
    <section className="panel stack">
      <div className="ac-head">
        <h2>Your online competitions</h2>
        <Link className={`btn ${list?.length === 0 ? "btn-main" : ""}`} href="/new">
          New competition
        </Link>
      </div>
      <Problem>{task.error ?? (list ? null : error)}</Problem>
      {list?.length === 0 ? <p className="soft">None yet. Make one here, or copy one from the desktop app on its Backup page.</p> : null}
      {list?.length ? (
        <ul className="ac-rows">
          {list.map((c) => (
            <li key={c.id}>
              <p className="ac-main">
                <strong>{c.name}</strong>
                <span>
                  {c.code}, created {ago(c.createdAt)}
                </span>
              </p>
              <Button aria-label={`Open ${c.name}`} disabled={task.busy} onClick={() => open(c)}>
                {task.busy && opening === c.id ? "Opening…" : "Open"}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Profile({ account, hint }: { account: Account; hint: string }) {
  const [form, setForm] = useState<{ name: string; about: string } | null>(null);
  const [done, setDone] = useState(false);
  const task = useTask();
  const now = form ?? account;
  const set = (change: Partial<{ name: string; about: string }>) => {
    setDone(false);
    setForm({ name: now.name, about: now.about, ...change });
  };
  return (
    <Section title="Profile" hint="Administrators see this.">
      <form
        className="ac-form"
        onSubmit={(e) => {
          e.preventDefault();
          void task.run(async () => {
            await changeAccount("profile", { name: now.name.trim(), about: now.about.trim() });
            setForm(null);
            setDone(true);
          });
        }}
      >
        <div className="cols">
          <Field label="Name">
            <Input required autoComplete="name" value={now.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="Email" hint={account.verified ? null : hint}>
            <Input readOnly value={account.email} />
          </Field>
        </div>
        <Field label="Group, and what you run">
          <Input maxLength={300} value={now.about} onChange={(e) => set({ about: e.target.value })} />
        </Field>
        <Problem>{task.error}</Problem>
        <div className="row">
          <Button type="submit" disabled={task.busy || !form || !now.name.trim()}>
            Save profile
          </Button>
          {done ? <span className="tag tag-good">Saved</span> : null}
        </div>
      </form>
    </Section>
  );
}

function Password({ account }: { account: Account }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [tried, setTried] = useState(false);
  const [done, setDone] = useState(false);
  const task = useTask();
  const ways = [account.hasGoogle ? "Google" : null, account.hasPassword ? "your email address and password" : null].filter(Boolean).join(", or ");
  return (
    <Section title="Signing in">
      <div className="ac-head">
        <p>You sign in with {ways}.</p>
        {open ? null : (
          <Button
            onClick={() => {
              setOpen(true);
              setDone(false);
            }}
          >
            {account.hasPassword ? "Change password" : "Add a password"}
          </Button>
        )}
      </div>
      {done ? <Notice kind="good">Your password is saved. Other browsers that were signed in are now signed out.</Notice> : null}
      {open ? (
        <form
          noValidate
          className="ac-form ac-short"
          onSubmit={(e) => {
            e.preventDefault();
            setTried(true);
            if (tooShort(password) || (account.hasPassword && !current)) return;
            void task.run(async () => {
              await changeAccount("password", { ...(account.hasPassword ? { current } : {}), password });
              setCurrent("");
              setPassword("");
              setTried(false);
              setOpen(false);
              setDone(true);
            });
          }}
        >
          <input type="email" autoComplete="username" value={account.email} readOnly hidden />
          {account.hasPassword ? (
            <PasswordField label="Current password" autoComplete="current-password" error={tried && !current ? "Fill in the password you use now." : null} value={current} onChange={(e) => setCurrent(e.target.value)} />
          ) : null}
          <PasswordField label="New password" autoComplete="new-password" hint={`At least ${MIN_ACCOUNT_PASSWORD} characters. Other browsers are signed out.`} error={tried ? tooShort(password) : null} value={password} onChange={(e) => setPassword(e.target.value)} />
          <Problem>{task.error}</Problem>
          <div className="row">
            <Button kind="main" type="submit" disabled={task.busy}>
              Save password
            </Button>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </form>
      ) : null}
    </Section>
  );
}

function Devices() {
  const { data, reload } = useLoad<LinkedDevice[]>("account/devices");
  const [removing, setRemoving] = useState<LinkedDevice | null>(null);
  const task = useTask();
  if (!data?.length) return null;
  return (
    <Section title="Linked PCs" hint="The desktop app on these can copy competitions online in your name.">
      <ul className="ac-rows">
        {data.map((d) => (
          <li key={d.id}>
            <p className="ac-main">
              <strong>{d.label}</strong>
              <span>Linked {ago(d.createdAt)}</span>
            </p>
            <Button aria-label={`Remove ${d.label}`} onClick={() => setRemoving(d)}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
      {removing ? (
        <Confirm
          title={`Remove ${removing.label}?`}
          action="Remove"
          danger
          busy={task.busy}
          error={task.error}
          onClose={() => setRemoving(null)}
          onConfirm={() =>
            void task.run(async () => {
              await accountCall(`account/devices/${encodeURIComponent(removing.id)}/remove`, {});
              setRemoving(null);
              reload();
            })
          }
        >
          <p>That PC can no longer copy new competitions online until somebody links it again. Everything on it stays.</p>
        </Confirm>
      ) : null}
    </Section>
  );
}

function SetupKey() {
  const [key, setKey] = useState("");
  const task = useTask();
  return (
    <details className="ac-quiet">
      <summary>I have a setup key</summary>
      <form
        className="stack-s ac-short"
        onSubmit={(e) => {
          e.preventDefault();
          void task.run(() => changeAccount("setup", { key: key.trim() }));
        }}
      >
        <p className="small soft">Whoever installed this website has it. It makes your account an administrator.</p>
        <div className="ac-inline">
          <Field label="Setup key">
            <Input required type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
          <Button type="submit" disabled={task.busy || !key.trim()}>
            Become administrator
          </Button>
        </div>
        <Problem>{task.error}</Problem>
      </form>
    </details>
  );
}

/* Links from an email or an administrator */

/**
 * The secret from the address, which is cleaned at once so that it is not left in the history. It
 * comes after the #, which browsers do not send to any server.
 */
function useToken(): string | null {
  const read = () => new URLSearchParams(location.hash.slice(1)).get("token");
  const [token, setToken] = useState(read);
  useEffect(() => {
    // A second link opened in the same tab only changes what comes after the #.
    const take = () => {
      const now = read();
      if (now) setToken(now);
      if (location.hash) history.replaceState(null, "", location.pathname);
    };
    take();
    addEventListener("hashchange", take);
    return () => removeEventListener("hashchange", take);
  }, []);
  return token;
}

export function ResetPage() {
  const token = useToken();
  const view = useAccount();
  const [password, setPassword] = useState("");
  const [tried, setTried] = useState(false);
  const [done, setDone] = useState(false);
  const task = useTask();
  if (view.phase === "off") return <Redirect to="/app" replace />;
  return (
    <CardPage>
      <div className="ac-card">
        <h1>{done ? "Your new password is set" : "Set a new password"}</h1>
        {done ? (
          <>
            <p>You are signed in here. Other browsers and linked PCs may ask you to sign in again.</p>
            <Link className="btn btn-main" href="/account">
              Go to your account
            </Link>
          </>
        ) : token ? (
          <form
            noValidate
            className="ac-form"
            onSubmit={(e) => {
              e.preventDefault();
              setTried(true);
              if (!tooShort(password)) void task.run(() => changeAccount("reset", { token, password }).then(() => setDone(true)));
            }}
          >
            <PasswordField label="New password" autoComplete="new-password" hint={`At least ${MIN_ACCOUNT_PASSWORD} characters.`} error={tried ? tooShort(password) : null} value={password} onChange={(e) => setPassword(e.target.value)} />
            <Problem>{task.error}</Problem>
            <Button kind="main" type="submit" disabled={task.busy}>
              {task.busy ? "Saving…" : "Save password"}
            </Button>
          </form>
        ) : (
          <>
            <p>This link is not complete. Open it again from the message you received, or ask for a new one.</p>
            <Link className="btn" href="/account">
              Go to sign in
            </Link>
          </>
        )}
      </div>
    </CardPage>
  );
}

export function VerifyPage() {
  const token = useToken();
  const view = useAccount();
  const [done, setDone] = useState(false);
  const task = useTask();
  const asked = useRef<string | null>(null);
  const verify = () => void task.run(() => changeAccount("verify", { token }).then(() => setDone(true)));
  const who = view.account?.id;
  useEffect(() => {
    if (!token || !who || asked.current === who) return;
    asked.current = who;
    verify();
  }, [who]);
  const missing = accountMissing(view);
  if (missing) return missing;
  // Opening the link proves nothing by itself: it counts for whoever is signed in.
  if (token && !who)
    return (
      <CardPage>
        <SignIn methods={view.methods} next={null} title="Sign in to confirm your address">
          <p className="soft">Use the account you made with this address.</p>
        </SignIn>
      </CardPage>
    );
  return (
    <CardPage>
      <div className="ac-card">
        <h1>{done ? "Your email address is confirmed" : task.error || !token ? "Not confirmed" : "Confirming your email address…"}</h1>
        {token ? <Problem>{task.error}</Problem> : <p>This link is not complete. Open it again from the email.</p>}
        {task.error && token ? (
          <Button disabled={task.busy} onClick={verify}>
            Try again
          </Button>
        ) : null}
        {done || task.error || !token ? (
          <Link className={`btn ${done ? "btn-main" : ""}`} href="/account">
            Go to your account
          </Link>
        ) : null}
      </div>
    </CardPage>
  );
}

/* Linking a scoring PC */

/**
 * The code is always typed here, never taken from the address. Otherwise anybody could send a link for
 * their own PC, and one careless click would let it in.
 */
export function LinkPage() {
  const view = useAccount();
  const [code, setCode] = useState<string | null>(null);
  const missing = accountMissing(view);
  if (missing) return missing;
  const { account } = view;
  if (!account)
    return (
      <CardPage>
        <SignIn methods={view.methods} next="/link" title="Sign in to link your PC">
          <p className="soft">After this you type the code that your PC shows.</p>
        </SignIn>
      </CardPage>
    );
  return <CardPage>{code ? <ConfirmPc key={code} code={code} account={account} onAgain={setCode} /> : <TypeCode onCode={setCode} />}</CardPage>;
}

function TypeCode({ error, onCode }: { error?: string | null; onCode: (code: string) => void }) {
  const [code, setCode] = useState("");
  return (
    <form
      className="ac-card"
      onSubmit={(e) => {
        e.preventDefault();
        onCode(code);
      }}
    >
      <h1>Link a PC</h1>
      <Problem>{error}</Problem>
      <p className="soft">On the PC, open the competition, then Backup, and choose "Sign in to the website". It shows a code.</p>
      <Field label="Code on the PC's screen">
        <Input className="input ac-code-input" autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="ABCD-EFGH" value={code} onChange={(e) => setCode(tidyUserCode(e.target.value))} />
      </Field>
      <Button kind="main" type="submit" disabled={code.length !== 9}>
        Continue
      </Button>
      <p className="small soft">Did somebody send you a code? Do not type it here. It would let their PC use your account.</p>
    </form>
  );
}

function ConfirmPc({ code, account, onAgain }: { code: string; account: Account; onAgain: (code: string) => void }) {
  const asked = useLoad<{ label: string; createdAt: number }>(`account/device?code=${encodeURIComponent(code)}`);
  const [answer, setAnswer] = useState<"allowed" | "refused" | null>(null);
  const task = useTask();
  if (answer)
    return (
      <div className="ac-card">
        <h1>{answer === "allowed" ? "Your PC is linked" : "Nothing was linked"}</h1>
        <p>{answer === "refused" ? "That PC cannot use your account. If you did not ask for this, you can close this page." : account.status === "approved" ? "Go back to the PC. It carries on by itself." : "Go back to the PC. It can copy competitions online once an administrator has approved your account."}</p>
        <Link className="ac-link" href="/account">
          Go to your account
        </Link>
      </div>
    );
  if (!asked.data) return asked.error ? <TypeCode error={asked.error} onCode={onAgain} /> : <p className="ac-wait">One moment…</p>;
  const { label, createdAt } = asked.data;
  const confirm = (allow: boolean) =>
    void task.run(async () => {
      await accountCall("account/device/confirm", { userCode: code, allow });
      setAnswer(allow ? "allowed" : "refused");
    });
  return (
    <>
      <div className="ac-card">
        <div className="stack-s">
          <h1>Are you sitting at this PC?</h1>
          <p className="soft">
            It calls itself <strong>{label}</strong> and asked {ago(createdAt)}.
          </p>
        </div>
        <div className="ac-code">{code}</div>
        <p>If you allow it, the TrophyBase app on that PC can copy competitions online in your name, until you remove it from your account.</p>
        <p>
          <strong>Allow this only if you are sitting at that PC and started this there yourself.</strong>
        </p>
        {account.status === "pending" ? <Notice kind="warn">Your account still waits for approval. You can link the PC now; copying online works once you are approved.</Notice> : null}
        {account.status === "blocked" ? <Notice kind="bad">This account is blocked, so the PC will not be able to copy anything online.</Notice> : null}
        <Problem>{task.error}</Problem>
        <div className="ac-pair">
          <Button disabled={task.busy} onClick={() => confirm(false)}>
            Not me
          </Button>
          <Button kind="main" disabled={task.busy} onClick={() => confirm(true)}>
            Allow this PC
          </Button>
        </div>
      </div>
      <p className="small soft ac-swap">
        Signed in as {account.email}.{" "}
        <button type="button" className="ac-link small" onClick={() => void task.run(signOut)}>
          Use another account
        </button>
      </p>
    </>
  );
}
