import { formatPoints, type PublicPage as Page } from "@trophybase/core";
import { useEffect, useState } from "react";
import { api, ApiError } from "../lib/api.ts";
import { clock, dateRange } from "../lib/format.ts";
import { Empty, Notice, Tabs, TeamNumber } from "../ui.tsx";

/** Results the organisers chose to publish. Open to anyone with the link. */
export function PublicPage({ code }: { code: string }) {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<"missing" | "offline" | null>(null);
  const [open, setOpen] = useState("0");
  useEffect(() => {
    const load = () =>
      api<Page>(`/api/public/${code}`).then(
        (p) => {
          setPage(p);
          setError(null);
        },
        (e) => setError(e instanceof ApiError && e.status === 404 ? "missing" : "offline"),
      );
    void load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [code]);

  if (error === "missing") {
    return (
      <main className="page">
        <Empty title="No competition uses this code">Check the code with the organisers.</Empty>
      </main>
    );
  }
  const results = page?.results;
  const trophy = results?.trophies[Number(open)];
  return (
    <>
      <header className="hero" style={results?.comp.accent ? ({ "--comp": results.comp.accent } as object) : undefined}>
        <div className="hero-in">
          <div>
            <h1>{page?.name ?? "Results"}</h1>
            {results ? <p>{[results.comp.theme, dateRange(results.comp.startDate, results.comp.endDate), results.comp.venue].filter(Boolean).join(" · ")}</p> : null}
          </div>
        </div>
      </header>
      <main className="page">
        {error === "offline" ? <Notice kind="warn">No connection. {page ? "These may not be the latest results." : "Trying again shortly."}</Notice> : null}
        {page && !results ? <Empty title="Results are not out yet">They appear here as soon as the organisers publish them.</Empty> : null}
        {results ? (
          <>
            <Tabs label="Trophies" value={open} onChange={setOpen} options={results.trophies.map((t, i) => [String(i), t.name])} />
            {trophy ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Place</th>
                      <th>Team</th>
                      <th className="num">Out of {formatPoints(trophy.max, 0)}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trophy.rows.map((r, i) => (
                      <tr key={i} className={r.place <= 3 ? "podium" : ""}>
                        <td className="place">{r.place}</td>
                        <td>
                          <span className="team">
                            <TeamNumber n={r.number} /> {r.team}
                          </span>
                        </td>
                        <td className="num total-cell">{formatPoints(r.total, results.comp.decimals)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            <p className="small soft">
              Published {clock(results.at)}. {results.comp.footnote}
            </p>
          </>
        ) : null}
      </main>
    </>
  );
}
