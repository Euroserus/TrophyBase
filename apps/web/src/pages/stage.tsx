import { formatPoints } from "@trophybase/core";
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { ordinal, plural } from "../lib/format.ts";
import { useComp, useResults } from "../lib/hooks.ts";
import { Button, TeamNumber } from "../ui.tsx";

type Slide = { trophy: number; shown: number };

/** Full screen for the closing parade: one press reveals the next place, last to first. */
export function StagePage() {
  const state = useComp();
  const live = useResults();
  // A late mark must not change what is on the screen halfway through the ceremony.
  const [results] = useState(live);
  const [scores, setScores] = useState(false);
  const [at, setAt] = useState(0);
  // Overall trophies are what everyone is waiting for, so they come last.
  const trophies = useMemo(() => [...results.trophies].sort((a, b) => Number(!!a.trophy.overall) - Number(!!b.trophy.overall)), [results]);
  const winners = trophies.map((t) => t.rows.filter((r) => r.place <= t.trophy.places && r.total > 0));
  const slides = useMemo(
    () =>
      trophies.flatMap((_, trophy): Slide[] => {
        const places = [...new Set(winners[trophy]!.map((r) => r.place))];
        return Array.from({ length: places.length + 1 }, (_, shown) => ({ trophy, shown }));
      }),
    [trophies],
  );
  const missing = trophies.reduce((n, t) => n + t.rows.reduce((m, r) => m + r.missing.length, 0), 0);
  const go = (by: number) => setAt((i) => Math.min(slides.length - 1, Math.max(0, i + by)));

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ([" ", "ArrowRight", "PageDown", "Enter"].includes(e.key)) go(1);
      else if (["ArrowLeft", "PageUp"].includes(e.key)) go(-1);
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [slides]);

  const slide = slides[at];
  if (!slide) {
    return (
      <main className="stage">
        <h1>No trophies yet</h1>
        <Link className="btn" href="/results">
          Back
        </Link>
      </main>
    );
  }
  const t = trophies[slide.trophy]!;
  const places = [...new Set(winners[slide.trophy]!.map((r) => r.place))].sort((a, b) => b - a);
  const visible = new Set(places.slice(0, slide.shown));
  const division = state.divisions.find((d) => d.id === t.trophy.divisionId)?.name;
  return (
    <main className="stage" style={state.settings.accent ? ({ "--comp": state.settings.accent } as object) : undefined} onClick={() => go(1)}>
      <p className="stage-sub">{state.settings.name}</p>
      <h1>{t.trophy.name}</h1>
      <p className="stage-sub">{[t.trophy.description, division].filter(Boolean).join(" · ") || " "}</p>
      <div aria-live="polite">
        {[...places].reverse().map((place) =>
          visible.has(place) ? (
            <div key={place} style={{ margin: "2vh 0" }}>
              <div className="stage-place">{place === 1 ? "Winner" : ordinal(place)}</div>
              {winners[slide.trophy]!.filter((r) => r.place === place).map((r) => {
                const team = state.teams.find((x) => x.id === r.teamId)!;
                return (
                  <div key={r.teamId} className={`stage-row ${place === 1 ? "stage-first" : ""}`}>
                    <TeamNumber n={team.number} />
                    {team.name}
                    {scores ? <span style={{ opacity: 0.7 }}>{formatPoints(r.total, state.settings.decimals)}</span> : null}
                  </div>
                );
              })}
            </div>
          ) : null,
        )}
        {!places.length && slide.shown === 0 ? <p className="stage-sub">No results yet</p> : null}
      </div>
      <div className="stage-foot" onClick={(e) => e.stopPropagation()}>
        <span className="row">
          <Link className="btn btn-small" href="/results">
            Exit
          </Link>
          <Button className="btn-small" onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())}>
            Full screen
          </Button>
          <Button className="btn-small" onClick={() => setScores(!scores)}>
            {scores ? "Hide points" : "Show points"}
          </Button>
        </span>
        <span>{at === 0 && missing ? `Careful: ${plural(missing, "sheet is", "sheets are")} outstanding` : "Space or click for the next place"}</span>
        <span>
          {slide.trophy + 1} / {trophies.length}
        </span>
      </div>
    </main>
  );
}
