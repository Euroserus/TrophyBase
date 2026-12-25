import "./landing.css";
import { activityMax } from "@trophybase/core";
import { TEMPLATES } from "@trophybase/templates";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { plural } from "../lib/format.ts";
import { Support } from "../lib/support.tsx";
import { Button, Icon, Input, type IconName } from "../ui.tsx";

const GITHUB = "https://github.com/Euroserus/TrophyBase";
const EVENT_GUIDE = `${GITHUB}/blob/main/docs/event-guide.md`;

/** Made by tools/home-shots.mjs, which fixes these sizes. The last value says whether there is a dark version. */
const SHOTS = {
  "phone-sheet": [540, 1052, true],
  "phone-offline": [540, 1052, true],
  progress: [1200, 1040, true],
  new: [1100, 623, true],
  badge: [760, 328, false],
  disagreement: [1100, 695, true],
  table: [1100, 695, true],
  results: [1300, 832, true],
  stage: [1200, 675, false],
  "team-sheet": [800, 716, false],
} as const;

const SECTIONS = [
  ["how", "How it works"],
  ["ways", "Ways to run it"],
  ["safe", "Keeping marks safe"],
  ["scoring", "What it scores"],
  ["accounts", "Accounts and cost"],
  ["questions", "Questions"],
] as const;

type Device = "windows" | "mac" | "phone" | "other";

const device: Device = (() => {
  const ua = navigator.userAgent;
  // iPads call themselves Macs, but no Mac has a touch screen.
  if (/Android|iPhone|iPad|iPod|Mobile/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "phone";
  return /Windows/.test(ua) ? "windows" : /Macintosh/.test(ua) ? "mac" : "other";
})();

export function LandingPage() {
  // The page arrives after the browser has already looked for the part an address points to, and
  // that part may still be shut.
  useEffect(() => {
    const show = (behavior: ScrollBehavior) => {
      const part = document.getElementById(location.hash.slice(1));
      if (part instanceof HTMLDetailsElement) part.open = true;
      if (part) void document.fonts.ready.then(() => part.scrollIntoView({ behavior }));
    };
    const changed = () => show("auto");
    // Choosing the same link again does not change the address, but the part may have been shut since.
    const again = (e: MouseEvent) => (e.target as Element).closest?.(`a[href="${location.hash || "#"}"]`) && changed();
    show("instant");
    addEventListener("hashchange", changed);
    document.addEventListener("click", again);
    return () => {
      removeEventListener("hashchange", changed);
      document.removeEventListener("click", again);
    };
  }, []);
  return (
    <div className="lp">
      <a className="lp-skip" href="#main">
        Skip to the content
      </a>
      <Header />
      <main id="main">
        <Opening />
        <HowItWorks />
        <div className="lp-parts lp-in">
          <h2>Good to know</h2>
          <Ways />
          <Safe />
          <Scoring />
          <Accounts />
          <Questions />
        </div>
        <section className="lp-band lp-close">
          <div className="lp-in">
            <h2>Set one up and try it</h2>
            <p>Make a practice competition, put in some marks and look at the standings. In the app you can do that right away, without an account.</p>
            <Actions />
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}

function Header() {
  const links = SECTIONS.map(([id, name]) => (
    <a key={id} href={`#${id}`}>
      {name}
    </a>
  ));
  return (
    <header className="lp-head">
      <div className="lp-in lp-head-in">
        <a className="lp-name" href="#main">
          <img src="/icon.svg" alt="" width="28" height="28" />
          TrophyBase
        </a>
        <nav className="lp-nav" aria-label="On this page">
          {links}
        </nav>
        <div className="lp-head-end">
          <Link className="lp-sign-in" href="/account">
            Sign in
          </Link>
          <Link className="btn" href="/app">
            Open the app
          </Link>
          <details
            className="lp-menu"
            onClick={(e) => {
              if ((e.target as Element).closest("a")) e.currentTarget.open = false;
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") e.currentTarget.open = false;
            }}
          >
            <summary>Menu</summary>
            <nav aria-label="On this page">
              {links}
              <Link href="/account">Sign in</Link>
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}

function Opening() {
  return (
    <section className="lp-band lp-open">
      {device === "phone" ? <Judging /> : null}
      <div className="lp-in lp-open-in">
        <div className="lp-open-text">
          <h1>Scoring for Scout competitions that keeps working without internet</h1>
          <p className="lp-lead">Judges mark on their own phones. Scorers see at once which sheets are in and which are missing. TrophyBase adds up the marks, ranks the teams for every trophy, and takes you through to the prize-giving.</p>
          <Actions />
        </div>
        <div className="lp-open-shots">
          <Shot name="progress" eager alt="The Progress page on a computer: a table with every activity down the side and every team across the top. Finished sheets are green, half-finished ones amber." />
          <Shot name="phone-sheet" phone eager alt="A mark sheet on a judge's phone, with large number buttons for each thing that is judged." />
        </div>
      </div>
      {device === "phone" ? null : <Judging />}
    </section>
  );
}

function Judging() {
  const [code, setCode] = useState("");
  const [, go] = useLocation();
  return (
    <div className="lp-judging">
      <form
        className="lp-in"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.length >= 3) go(`/join/${code.toUpperCase()}`);
        }}
      >
        <label htmlFor="lp-code">
          <strong>Judging? Enter your competition code.</strong> <span>Or scan your badge with the phone's camera.</span>
        </label>
        <div className="lp-judging-field">
          <Input id="lp-code" placeholder="Code" autoCapitalize="characters" autoComplete="off" spellCheck={false} minLength={3} maxLength={12} required value={code} onChange={(e) => setCode(e.target.value.replace(/[^a-z0-9]/gi, ""))} />
          <Button type="submit">Join</Button>
        </div>
      </form>
    </div>
  );
}

/** The two ways in. The download matches the computer; on a phone there is nothing to download. */
function Actions() {
  const windows = (
    <a key="w" href="/api/download/windows">
      Windows
    </a>
  );
  const mac = (
    <a key="m" href="/api/download/mac">
      Mac
    </a>
  );
  return (
    <div className="lp-actions">
      <div className="lp-buttons">
        <Link className="btn btn-main btn-big" href="/new">
          <Icon name="plus" />
          Create a competition online
        </Link>
        {device === "windows" || device === "mac" ? (
          <a className="btn btn-big" href={`/api/download/${device}`}>
            <Icon name="download" />
            Download for {device === "mac" ? "Mac" : "Windows"}
          </a>
        ) : null}
      </div>
      <p>
        {device === "phone" ? (
          <>The app is for {windows} and {mac} computers. On a phone you need no app: join a competition with its code and mark in the browser.</>
        ) : device === "other" ? (
          <>Or download the app for {windows} or {mac}.</>
        ) : (
          <>The app is free, needs no account, and is also there for {device === "windows" ? mac : windows}.</>
        )}{" "}
        Creating one online needs <a href="#accounts">an approved account</a>.
      </p>
    </div>
  );
}

function Shot({ name, alt, phone, eager }: { name: keyof typeof SHOTS; alt: string; phone?: boolean; eager?: boolean }) {
  const [width, height, dark] = SHOTS[name];
  return (
    <picture className={`lp-shot lp-shot-${name} ${phone ? "lp-shot-phone" : ""}`}>
      {dark ? <source srcSet={`/home/${name}-dark.webp`} media="(prefers-color-scheme: dark)" /> : null}
      <img src={`/home/${name}.webp`} alt={alt} width={width} height={height} loading={eager ? undefined : "lazy"} decoding="async" />
    </picture>
  );
}

/** One subject, shut until somebody wants to know. Links to its id open it. */
function Part({ id, icon, title, text, children }: { id: string; icon: IconName; title: string; text: string; children: ReactNode }) {
  return (
    <details className="lp-part" id={id}>
      <summary>
        <span className="mark">
          <Icon name={icon} />
        </span>
        <span>
          <h3>{title}</h3>
          <span>{text}</span>
        </span>
        <Icon name="open" />
      </summary>
      <div className="lp-part-body">{children}</div>
    </details>
  );
}

/** The rest of the story, for whoever wants it. */
const More = ({ children }: { children: ReactNode }) => (
  <details className="more-options lp-more">
    <summary>
      <Icon name="plus" />
      More about this
    </summary>
    <div className="stack">{children}</div>
  </details>
);

function Phase({ when, children }: { when: string; children: ReactNode }) {
  return (
    <section className="lp-phase">
      <h3 className="lp-when">{when}</h3>
      <div className="lp-steps">{children}</div>
    </section>
  );
}

function HowItWorks() {
  return (
    <>
      <section className="lp-section lp-in" id="how">
        <header className="lp-intro">
          <h2>How it works, from the first plan to the prize-giving</h2>
          <p>You need one computer to set things up. Everybody else uses the phone in their pocket, or paper.</p>
        </header>

        <Phase when="Before the weekend">
          <article className="lp-step lp-step-wide-shot">
            <div>
              <h4>
                <Icon name="template" /> Start from something you already have
              </h4>
              <p>
                <strong>A template.</strong> Kon-Tiki Raft, Kon-Tiki Fringe, Beaver Rose and Gordon Shield are built in, with their activities, marks and trophies. Change whatever is different this year. Other organisers can share templates on the website too.
              </p>
              <More>
              <p>
                <strong>Your mark sheets as text.</strong> Paste them from a Word document. A numbered line becomes an activity, and each line with a number after it becomes something to mark:
              </p>
              <pre className="lp-sample">{`3. Raft frame\nLashings tight: 15\nLashings neat: 15\nLifejackets present: 6 count`}</pre>
              <p>
                <strong>The old Access scoring file.</strong> The app reads its activities and trophies, and last year's teams and marks if you want them. This needs a Windows PC with Microsoft Office.
              </p>
              </More>
            </div>
            <Shot name="new" alt="The New competition page, with cards for each template: how many activities and trophies it has and what it is for." />
          </article>

          <article className="lp-step lp-step-badge">
            <div>
              <h4>
                <Icon name="addPerson" /> Add the teams, then the people
              </h4>
              <p>Paste the team list from your spreadsheet. Then add your helpers, if you want judges to mark on their own phones. A printed QR badge signs them in, with nothing to type.</p>
              <More>
                <p>Judges are given only the activities they mark. Department heads look after the judges and marks of their own section. Scorers can fill in any sheet, and viewers can look but not change anything.</p>
                <p>Each person gets a username and a password, or a QR badge you print.</p>
              </More>
            </div>
            <Shot name="badge" alt="A judge's badge: a QR code next to the name Sam Bosun, the word Judge, and the activities they mark." />
          </article>
        </Phase>

        <Phase when="During the weekend">
          <article className="lp-step lp-step-phone">
            <Shot name="phone-offline" phone alt="The same mark sheet with no signal. The button at the top right says Offline and how many marks are kept on the phone." />
            <div>
              <div>
                <h4>
                <Icon name="phone" /> Judges mark on their phones
              </h4>
                <p>A judge picks an activity and a team, and taps a number for each thing on the sheet. The total adds up as they go. When they hand the sheet in, TrophyBase points out anything still blank and opens the next team.</p>
              </div>
              <div>
                <h4>
                <Icon name="offline" /> No signal? They carry on
              </h4>
                <p>Every mark is stored on the phone first and sent afterwards, by itself, once there is signal again.</p>
                <More>
                <p>Out of range, the button at the top right turns yellow and counts what is waiting. The judge can close the browser, open it again and keep marking.</p>
                <p>Back in range, the marks go up by themselves and the button says <em>All sent</em>. A judge who never gets a signal can hand the marks to the scoring PC over its Wi-Fi, or save them to a file and pass that on.</p>
                </More>
                <p className="lp-aside">The phone has to open the website and sign in once while it still has signal. Do that before people leave for the campsite.</p>
              </div>
            </div>
          </article>

          <article className="lp-step lp-step-wide-shot">
            <div>
              <h4>
                <Icon name="progress" /> Scorers see what is missing, and settle what does not match
              </h4>
              <p>The Progress page shows every activity against every team, so you can see on Saturday afternoon which judge still owes you a sheet.</p>
              <More>
                <p>If two people gave different marks for the same thing, TrophyBase does not quietly pick one. It shows both, says who gave each, and asks a scorer to choose.</p>
                <p>When an activity is final, lock it. Marks that turn up late for a locked activity are held for an admin to accept or leave out.</p>
              </More>
            </div>
            <Shot name="disagreement" alt="A disagreement to settle: Sam Bosun gave 13 and Alex Rigger gave 11 for the same lashings. A scorer picks one." />
          </article>

          <article className="lp-step lp-step-wide-shot">
            <div>
              <h4>
                <Icon name="file" /> Paper is still welcome
              </h4>
              <p>Print blank judge sheets with a column for every team. When they come back, a scorer opens the activity as a table and types the marks straight in, using the arrow keys to move about.</p>
              <More>
                <p>If there is no time for every line, type in just the total from the bottom of the sheet.</p>
              </More>
            </div>
            <Shot name="table" alt="One activity as a table with a row for each team and a box for each mark, for typing in paper sheets." />
          </article>
        </Phase>

        <Phase when="At the end">
          <article className="lp-step lp-step-stacked">
            <h4>
                <Icon name="results" /> The standings are already there
              </h4>
            <p>Every trophy has its own table, worked out again with each mark that comes in. It says how many sheets are still outstanding, so nobody announces a result too early.</p>
            <More>
                <p>Tap a team to see what its total is made of.</p>
                <p>Teams on the same total are compared on the tie-breakers you chose, such as construction marks. If they are still equal, they share the place. Penalties for breaking competition rules are listed with a reason and come off the trophies you say they should.</p>
                <p>When you are happy, freeze the marks. Judges and scorers can then change nothing more.</p>
            </More>
            <Shot name="results" alt="Standings for a trophy: place, team number, team name and total for each team, with the top three highlighted." />
          </article>
        </Phase>
      </section>

      <section className="lp-band lp-prize">
        <div className="lp-in">
          <div>
            <h3>Prize-giving, one place at a time</h3>
            <p>Connect a projector and press the space bar. Each press shows the next place, from last to first, and the overall trophies come at the end. The results are fixed when you open it, so a late mark cannot change the screen halfway through.</p>
          </div>
          <Shot name="stage" alt="The prize-giving screen: the trophy's name, third place, second place, and the winner in the largest letters." />
        </div>
      </section>

      <section className="lp-section lp-in lp-after">
        <div>
          <h3>Then hand everything out</h3>
          <dl className="lp-list">
            <dt><Icon name="print" /> Print, or save as PDF</dt>
            <dd>Standings, a page of winners for the parade, and a score sheet for each team with its marks, places and comments.</dd>
            <dt><Icon name="table" /> Export</dt>
            <dd>Any table, or all the marks at once, as a file that opens in Excel.</dd>
            <dt><Icon name="publish" /> Publish</dt>
            <dd>Put the standings you choose at a link that anyone can open. Until you do, the public sees nothing. This needs the competition to be online.</dd>
            <dt><Icon name="template" /> Use it again</dt>
            <dd>Save the activities and trophies as a template for next year, without this year's teams and marks.</dd>
          </dl>
        </div>
        <Shot name="team-sheet" alt="A printed score sheet for one team, listing every activity with its points and place." />
      </section>
    </>
  );
}

type Part = "phones" | "online" | "pc" | "backup";
type Path = "phones-online" | "phones-pc" | "pc-online" | "pc-backup";

/** Who talks to whom. Parts that a way of running does not use stay faint, so the four can be compared. */
function Routes({ parts, paths, backup, label }: { parts: Part[]; paths: Path[]; backup?: string; label: string }) {
  const on = (p: Part) => (parts.includes(p) ? "lp-on" : "lp-off");
  const line = (p: Path) => (paths.includes(p) ? "lp-on" : "lp-off");
  return (
    <svg className="lp-routes" viewBox="6 0 342 164" role="img" aria-label={label}>
      <g className="lp-lines">
        <path className={line("phones-online")} d="M66 66 L138 38" />
        <path className={line("phones-pc")} d="M66 88 L138 112" />
        <path className={line("pc-online")} d="M168 60 V88" />
        <path className={line("pc-backup")} d="M200 113 H262" />
      </g>
      <g className={on("phones")}>
        <rect x="28" y="50" width="28" height="50" rx="4" />
        <path d="M38 93 h8" />
        <text x="42" y="120">Phones</text>
      </g>
      <g className={on("online")}>
        <path d="M152 50 h34 a11 11 0 0 0 1.5 -21.9 a17 17 0 0 0 -32 -3.6 a13 13 0 0 0 -3.5 25.5 z" />
        <text x="208" y="42" className="lp-start">Website</text>
      </g>
      <g className={on("pc")}>
        <path d="M148 96 h40 v27 h-40 z M140 131 h56" />
        <text x="168" y="151">Scoring PC</text>
      </g>
      <g className={on("backup")}>
        <path d="M272 99 h13 l4 5 h19 v25 h-36 z" />
        <text x="290" y="151">{backup ?? "Backups"}</text>
      </g>
    </svg>
  );
}

function Ways() {
  return (
    <Part id="ways" icon="cloud" title="Four ways to run it" text="On the website, on a PC without internet, or both">
        <header className="lp-intro">
          <p>It depends on the signal at your venue. You can change your mind later: a competition on a PC can be copied to the website, and one on the website can be brought down to a PC.</p>
        </header>
        <ul className="lp-ways">
          <li>
            <Routes parts={["phones", "online"]} paths={["phones-online"]} label="Phones and computers connect to the website. No scoring PC is used." />
            <div>
              <h3>Website only</h3>
              <p className="lp-for">For a venue with good signal</p>
              <p>Nothing to install. You set up, mark and work out results in the browser on any computer or phone. Short gaps in signal do not matter, because phones keep their marks until they can send them.</p>
            </div>
          </li>
          <li>
            <Routes parts={["phones", "online", "pc", "backup"]} paths={["phones-online", "phones-pc", "pc-online", "pc-backup"]} label="Phones connect to the website or to the scoring PC. The PC and the website keep each other up to date, and the PC writes backups." />
            <div>
              <h3>Website and scoring PC together</h3>
              <p className="lp-for">For Wi-Fi at the house, but not at the campsites</p>
              <p>Judges use the website. The app on one PC holds a second full copy and keeps in step whenever there is internet. If the line goes down, the PC carries on, and the two catch up afterwards.</p>
            </div>
          </li>
          <li>
            <Routes parts={["phones", "pc", "backup"]} paths={["phones-pc", "pc-backup"]} label="Phones connect straight to the scoring PC, which writes backups. The website is not used." />
            <div>
              <h3>Scoring PC with no internet</h3>
              <p className="lp-for">For a venue with nothing at all</p>
              <p>The app runs the whole competition by itself. Phones join the PC's Wi-Fi or its own hotspot, or scorers type in paper sheets. No account is needed.</p>
            </div>
          </li>
          <li>
            <Routes parts={["phones", "pc", "backup"]} paths={["phones-pc", "pc-backup"]} backup="OneDrive, USB" label="As before, with the backups also written to a OneDrive folder or a USB stick." />
            <div>
              <h3>Scoring PC, with backups somewhere else</h3>
              <p className="lp-for">For when you do not want it on our website</p>
              <p>The same, with every backup also written to a OneDrive or Google Drive folder, or a USB stick. If the PC breaks, open the newest backup on another one.</p>
            </div>
          </li>
        </ul>
        <div className="lp-limits">
          <h3>What to know about phones on the PC's Wi-Fi</h3>
          <p>Phones open the PC's address by scanning a code on its screen, and this never needs internet. But phones will not fully install a web app from an address like that. Marks stay safe on the phone, yet the page may not open again until the phone is back near the PC. If your judges walk far, let them sign in on the website before the event instead.</p>
          <p>Windows will ask whether to let TrophyBase use the network. Allow both private and public networks, or phones cannot connect.</p>
        </div>
    </Part>
  );
}

function Safe() {
  return (
    <Part id="safe" icon="verified" title="Why marks do not get lost" text="Every mark is in up to four places, and nothing is overwritten">
      <header className="lp-intro">
        <p>A mark is copied from place to place, never moved. With a scoring PC and the website together, it ends up in four.</p>
      </header>
      <ol className="lp-copies">
        <li>
          <h3>The judge's phone</h3>
          <p>Saved here before anything is sent. The phone keeps its copy afterwards, so it can send everything again if it has to.</p>
        </li>
        <li>
          <h3>The scoring PC</h3>
          <p>Holds every mark from every device, and still has them after a power cut.</p>
        </li>
        <li>
          <h3>The website</h3>
          <p>Holds the same. The PC and the website check with each other and fill in whatever the other one lacks.</p>
        </li>
        <li>
          <h3>Backup files</h3>
          <p>The PC writes a complete copy every two minutes while marks are coming in, to its own disk and to a second folder you choose.</p>
        </li>
      </ol>
      <div className="lp-history">
        <h3>Nothing is overwritten</h3>
        <p>Changing a mark adds a new entry and keeps the old one, with who made it and when. That history is part of every backup, and scorers can look through the latest changes. Sending the same marks twice never counts them twice.</p>
      </div>
      <h3 id="breaks">When something breaks</h3>
      <table className="lp-table" aria-labelledby="breaks">
        <thead>
          <tr>
            <th scope="col">What happened</th>
            <th scope="col">What you do</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">The internet is down</th>
            <td>Nothing. Keep marking, and everything catches up when it is back.</td>
          </tr>
          <tr>
            <th scope="row">The scoring PC died</th>
            <td>Install the app on another PC. Bring the competition down from the website, or open the newest file from your second backup folder.</td>
          </tr>
          <tr>
            <th scope="row">A judge lost their phone</th>
            <td>Remove that judge's access and give them a new badge. Marks that were already sent are safe. Marks that never left the phone are gone, so ask judges to come into range now and then.</td>
          </tr>
          <tr>
            <th scope="row">Some marks seem to be missing</th>
            <td>On the phone that took them, choose to send everything again. It is always safe to do.</td>
          </tr>
        </tbody>
      </table>
    </Part>
  );
}

/** Counted from the templates themselves, so that this never goes out of date. */
const templates = TEMPLATES.filter((t) => t.id !== "blank").map((t) => {
  const activities = t.docs.flatMap((d) => (d.entity === "activity" ? [d.data as Parameters<typeof activityMax>[0]] : []));
  return { ...t, activities: activities.length, trophies: t.docs.filter((d) => d.entity === "trophy").length };
});

function Scoring() {
  return (
    <Part id="scoring" icon="sum" title="What it can score" text="Mark sheets, times, places and tournaments, with templates ready to use">
        <header className="lp-intro">
          <p>Raft building, patrol camps, cooking, relays, ball games. Each activity is scored in whichever of these ways fits it.</p>
        </header>
        <div className="lp-kinds">
          <article>
            <h3><Icon name="criteria" /> Mark sheets</h3>
            <p>A list of things to judge, each with its own marks: a score out of 10, a yes or no, so many points for each item, points off for each fault, or a choice between levels. Several judges can mark the same team, and the average counts.</p>
          </article>
          <article>
            <h3><Icon name="timed" /> Times, distances and counts</h3>
            <p>Type in what was measured. The best of several attempts can count, or their sum or average. You decide how a result becomes points: by place, by bands, or in proportion.</p>
          </article>
          <article>
            <h3><Icon name="placing" /> Finishing places</h3>
            <p>Type in who came first, second and third. You set the points for each place, for finishing, and for having tried.</p>
          </article>
          <article>
            <h3><Icon name="tournament" /> Tournaments</h3>
            <p>TrophyBase draws the pools and makes the list of matches. Judges tap the winner or type the score. The best of each pool go through to the knockout rounds and the final.</p>
          </article>
          <article>
            <h3><Icon name="trophy" /> Trophies add it up your way</h3>
            <p>A trophy can count everything, one section such as cooking, or a few activities. Parts can simply be added, or each be given a share: 25% for crafts, 15% for volleyball, and so on.</p>
          </article>
          <article>
            <h3><Icon name="divisions" /> Seniors and juniors apart</h3>
            <p>Put teams in divisions, each with its own trophies and places. They can still do the same activities. A team that is excused from something is not marked down for it.</p>
          </article>
        </div>
        <h3 id="templates">Templates that are ready to use</h3>
        <ul className="lp-templates" aria-labelledby="templates">
          {templates.map((t) => (
            <li key={t.id}>
              <h4>{t.name}</h4>
              <p>{t.summary}</p>
              <p className="lp-count">
                {plural(t.activities, "activity", "activities")}, {plural(t.trophies, "trophy", "trophies")}
              </p>
            </li>
          ))}
        </ul>
        <p>Running something else? Start with an empty competition and add your own activities.</p>
    </Part>
  );
}

function Accounts() {
  return (
    <Part id="accounts" icon="user" title="Accounts and cost" text="Free. You only need an account to put a competition online">
      <header className="lp-intro">
        <p>
          The app is free and open source, under the <a href={`${GITHUB}/blob/main/LICENSE`}>MIT licence</a>. Anyone may use it, read the <a href={GITHUB}>code</a> and change it.
        </p>
      </header>
      <table className="lp-table" aria-label="What you need for each task">
        <thead>
          <tr>
            <th scope="col">You want to</th>
            <th scope="col">You need</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Judge at a competition</th>
            <td>
              <strong>No account.</strong> The organisers give you a badge, or a code with a username and password.
            </td>
          </tr>
          <tr>
            <th scope="row">Run a competition on your own PC</th>
            <td>
              <strong>No account.</strong> Download the app and start.
            </td>
          </tr>
          <tr>
            <th scope="row">Put a competition online</th>
            <td>
              <strong>An approved account.</strong> <Link href="/account">Sign up</Link> and say which group you are with. An administrator approves each account by hand, so ask well before the event.
            </td>
          </tr>
        </tbody>
      </table>
    </Part>
  );
}

function Questions() {
  return (
    <Part id="questions" icon="help" title="Questions people ask" text="iPhones, Access files, who sees the marks, and warnings when installing">
        <div className="lp-questions">
          <details>
            <summary>Does it work on an iPhone?</summary>
            <p>Yes, and on Android. It runs in the browser, so there is nothing to get from an app store.</p>
            <p>Judges who will be out of range should add it to their Home Screen: in Safari, tap Share, then Add to Home Screen. Open it from there and sign in once while there is still signal. The Home Screen copy may ask for a username and password even after the badge was scanned in Safari, so give iPhone users both.</p>
          </details>
          <details>
            <summary>What if the scoring PC dies halfway through?</summary>
            <p>Install the app on another PC and either bring the competition down from the website or open the newest backup file. Backups are made every two minutes while marks come in, but one on the broken PC's own disk is no help. Set the second backup folder to OneDrive or a USB stick before you start.</p>
          </details>
          <details>
            <summary>Can I bring in our Access file?</summary>
            <p>Yes, if it is from the old Access scoring system or a copy made from it. Use the app on a Windows PC with Microsoft Office. You can take only the activities and trophies for a new year, or the teams and marks as well. Afterwards you can copy the competition to the website.</p>
            <p>Other Access databases will not work. Paste those mark sheets as text instead.</p>
          </details>
          <details>
            <summary>Who can see the marks?</summary>
            <p>Owners, admins, scorers and viewers see everything. Department heads see only their own departments, and judges only the activities they mark, unless you allow more. The administrators of this website can open any competition on it, and are then listed among its people. The public sees nothing until you publish, and then only the standings you choose.</p>
            <p>Marks of an online competition are kept on our website's server, at Cloudflare. If you use only the app, they stay on your PC, the phones you connect and your backups.</p>
          </details>
          <details>
            <summary>Windows or Mac says the app is from an unknown developer. Is that normal?</summary>
            <p>Yes. Paid certificates remove that warning, and TrophyBase does not have one. Only download it from this site or from its page on GitHub.</p>
            <p>
              <strong>Windows</strong> shows "Windows protected your PC". Choose More info, then Run anyway.
            </p>
            <p>
              <strong>Mac</strong> refuses to open it the first time. Drag TrophyBase to Applications and try to open it. Then go to System Settings, Privacy &amp; Security, scroll down and choose Open Anyway.
            </p>
          </details>
          <details>
            <summary>Does everyone need a phone?</summary>
            <p>No. Print blank sheets for anyone who prefers paper, and let a scorer type them in. Phones and paper can be mixed, even for the same activity.</p>
          </details>
        </div>
    </Part>
  );
}

function Footer() {
  return (
    <footer className="lp-foot">
      <div className="lp-in">
        <p>
          <strong>TrophyBase</strong>
          <br />
          <Support />
          <br />
          An independent open-source project. It is not run or endorsed by any Scout organisation.
        </p>
        <nav aria-label="More about TrophyBase">
          <a href={EVENT_GUIDE}>Event guide</a>
          <a href={`${GITHUB}/releases`}>All downloads</a>
          <a href={GITHUB}>GitHub</a>
          <a href={`${GITHUB}/issues`}>Report a problem</a>
        </nav>
      </div>
    </footer>
  );
}
