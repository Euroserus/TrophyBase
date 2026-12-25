import { formatPoints, sectionColour, sectionIcon, sectionOfTrophy } from "@trophybase/core";
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { ordinal, plural } from "../lib/format.ts";
import { useComp, useResults, useTask } from "../lib/hooks.ts";
import { inApp } from "../lib/place.ts";
import { closeProjector, useProjector, useSlide, type Slide } from "../lib/projector.ts";
import { SectionMark } from "../icons.tsx";
import { Button, Icon, TeamNumber } from "../ui.tsx";

type Step = { trophy: number; shown: number };

/** Space, arrows and the buttons of a presenter's remote. */
function useKeys(go: (by: number) => void) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ([" ", "ArrowRight", "PageDown", "Enter"].includes(e.key)) go(1);
      else if (["ArrowLeft", "PageUp"].includes(e.key)) go(-1);
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [go]);
}

const toggleFullScreen = () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());

/** Full screen for the closing parade: one press reveals the next place, last to first. */
export function StagePage() {
  const state = useComp();
  const live = useResults();
  // A late mark must not change what is on the screen halfway through the ceremony.
  const [results] = useState(live);
  const [scores, setScores] = useState(false);
  const [at, setAt] = useState(0);
  const task = useTask();
  // Overall trophies are what everyone is waiting for, so they come last.
  const trophies = useMemo(() => [...results.trophies].sort((a, b) => Number(!!a.trophy.overall) - Number(!!b.trophy.overall)), [results]);
  const winners = useMemo(() => trophies.map((t) => t.rows.filter((r) => r.place <= t.trophy.places && r.total > 0)), [trophies]);
  const steps = useMemo(
    () =>
      trophies.flatMap((_, trophy): Step[] => {
        const places = [...new Set(winners[trophy]!.map((r) => r.place))];
        return Array.from({ length: places.length + 1 }, (_, shown) => ({ trophy, shown }));
      }),
    [trophies],
  );
  const missing = trophies.reduce((n, t) => n + t.rows.reduce((m, r) => m + r.missing.length, 0), 0);
  const go = useMemo(() => (by: number) => setAt((i) => Math.min(steps.length - 1, Math.max(0, i + by))), [steps]);
  useKeys(go);

  const draw = ({ trophy, shown }: Step): Slide => {
    const t = trophies[trophy]!;
    const rows = winners[trophy]!;
    const places = [...new Set(rows.map((r) => r.place))].sort((a, b) => b - a);
    const division = state.divisions.find((d) => d.id === t.trophy.divisionId)?.name;
    const section = sectionOfTrophy(state, t.trophy);
    return {
      comp: state.settings.name,
      accent: state.settings.accent ?? null,
      title: t.trophy.name,
      sub: [t.trophy.description, division].filter(Boolean).join(" · "),
      look: section ? { colour: sectionColour(section), icon: sectionIcon(section) } : null,
      places: places
        .slice(0, shown)
        .reverse()
        .map((place) => ({
          place,
          label: place === 1 ? "Winner" : ordinal(place),
          rows: rows
            .filter((r) => r.place === place)
            .map((r) => {
              const team = state.teams.find((x) => x.id === r.teamId)!;
              return { id: r.teamId, number: team.number, name: team.name, points: scores ? formatPoints(r.total, state.settings.decimals) : null };
            }),
        })),
      nothing: !places.length && shown === 0,
    };
  };
  const step = steps[at];
  const slide = step ? draw(step) : null;
  const projector = useProjector(slide, go);

  if (!step || !slide) {
    return (
      <main className="stage">
        <h1>No trophies yet</h1>
        <Link className="btn" href="/results">
          Back
        </Link>
      </main>
    );
  }
  const hint = () => {
    if (task.error) return task.error;
    if (at === 0 && missing) return `Careful: ${plural(missing, "sheet is", "sheets are")} outstanding`;
    if (!projector.shown) return "Space or click for the next place";
    // The audience looks at the other screen, so whoever announces may know what is coming.
    const next = steps[at + 1];
    if (!next) return "That was the last one";
    const coming = draw(next);
    const place = coming.places[0];
    return place && next.trophy === step.trophy ? `Next: ${place.label}, ${place.rows.map((r) => `${r.number} ${r.name}`).join(" and ")}` : `Next: ${coming.title}`;
  };
  return (
    <main className="stage" data-tone={slide.look?.colour} style={slide.accent ? ({ "--comp": slide.accent } as object) : undefined} onClick={() => go(1)}>
      <SlideView slide={slide} />
      <div className="stage-foot" onClick={(e) => e.stopPropagation()}>
        <span className="row">
          <Link className="btn btn-small" href="/results">
            <Icon name="close" />
            Exit
          </Link>
          <Button className="btn-small" onClick={toggleFullScreen}>
            Full screen
          </Button>
          <Button icon="present" className="btn-small" disabled={task.busy} onClick={() => (projector.shown ? projector.close() : void task.run(projector.open))}>
            {projector.shown ? "Close the projector" : "Show on a projector"}
          </Button>
          <Button className="btn-small" onClick={() => setScores(!scores)}>
            {scores ? "Hide points" : "Show points"}
          </Button>
        </span>
        <span role="status">{hint()}</span>
        <span>
          {step.trophy + 1} / {trophies.length}
        </span>
      </div>
    </main>
  );
}

function SlideView({ slide }: { slide: Slide }) {
  return (
    <>
      <p className="stage-sub">{slide.comp}</p>
      {slide.look ? <SectionMark section={{ name: "", order: 1, ...slide.look }} /> : null}
      <h1>{slide.title}</h1>
      <p className="stage-sub">{slide.sub || " "}</p>
      <div aria-live="polite">
        {slide.places.map((p) => (
          <div key={`${slide.title} ${p.place}`} style={{ margin: "2vh 0" }}>
            <div className="stage-place">{p.label}</div>
            {p.rows.map((r) => (
              <div key={r.id} className={`stage-row ${p.place === 1 ? "stage-first" : ""}`}>
                <TeamNumber n={r.number} />
                {r.name}
                {r.points !== null ? <span style={{ opacity: 0.7 }}>{r.points}</span> : null}
              </div>
            ))}
          </div>
        ))}
        {slide.nothing ? <p className="stage-sub">No results yet</p> : null}
      </div>
    </>
  );
}

/** The second window. It repeats the slide and nothing else, so no control is ever on the big screen. */
export function ProjectorPage() {
  const { slide, go } = useSlide();
  const [full, setFull] = useState(inApp);
  useEffect(() => {
    document.title = "Prize-giving";
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && inApp) closeProjector();
    };
    const changed = () => setFull(inApp || !!document.fullscreenElement);
    addEventListener("keydown", key);
    document.addEventListener("fullscreenchange", changed);
    return () => {
      removeEventListener("keydown", key);
      document.removeEventListener("fullscreenchange", changed);
    };
  }, []);
  useKeys(go);
  return (
    <main className="stage" data-tone={slide?.look?.colour} style={{ ...(slide?.accent ? { "--comp": slide.accent } : {}), cursor: full ? "none" : undefined } as object} onClick={() => go(1)}>
      {slide ? <SlideView slide={slide} /> : <p className="stage-sub">Open Prize-giving in the other window</p>}
      {full ? null : (
        <div className="stage-foot" onClick={(e) => e.stopPropagation()}>
          <span>Move this window to the projector first.</span>
          <Button className="btn-small" onClick={toggleFullScreen}>
            Full screen
          </Button>
        </div>
      )}
    </main>
  );
}
