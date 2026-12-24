import type { Activity, Award, Scoring } from "@trophybase/core";

export function ago(at: number | null, now = Date.now()): string {
  if (!at) return "never";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export const clock = (at: number) =>
  new Date(at).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });

export function dateRange(from?: string, to?: string): string {
  const show = (d: string) => new Date(`${d}T12:00`).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  if (!from) return to ? show(to) : "";
  return !to || to === from ? show(from) : `${show(from)} to ${show(to)}`;
}

/** Numbers without needless zeros: 7, 7.5. */
export const num = (n: number) => String(Math.round(n * 100) / 100);
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const ordinal = (n: number) => {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? "th"}`;
};

/** "1:23.4", "83.4" or "1:02:03" to seconds. null when it is not a time. */
export function parseTime(text: string): number | null {
  const parts = text.trim().replace(",", ".").split(":");
  if (!parts.length || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
  if (parts.length > 1 && Number(parts.at(-1)) >= 60) return null;
  return parts.reduce((t, p) => t * 60 + Number(p), 0);
}

export function formatTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round((seconds % 60) * 100) / 100;
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function parseNumber(text: string): number | null {
  const t = text.trim().replace(",", ".");
  return /^-?\d*\.?\d+$|^-?\d+\.$/.test(t) ? Number(t) : null;
}

export function formatValue(s: Scoring, v: number): string {
  if (s.kind === "measure") return s.unit === "time" ? formatTime(v) : `${num(v)}${s.unitLabel ? ` ${s.unitLabel}` : ""}`;
  if (s.kind === "placing") return ordinal(v);
  return num(v);
}

function describeAward(a: Award): string {
  switch (a.kind) {
    case "places":
      return `points by place: ${a.table.join(", ")}`;
    case "bands":
      return `points by band, up to ${num(Math.max(0, ...a.bands.map((b) => b.points)))}`;
    case "linear":
      return `best scores ${num(a.max)}, worst ${num(a.min)}`;
    case "raw":
      return a.factor === 1 ? `one point each, up to ${num(a.max)}` : `${num(a.factor)} points each, up to ${num(a.max)}`;
  }
}

/** One line on how an activity is marked. */
export function describeScoring(a: Pick<Activity, "scoring">): string {
  const s = a.scoring;
  switch (s.kind) {
    case "criteria":
      return plural(s.criteria.length, "criterion", "criteria");
    case "measure":
      return `${s.unit === "time" ? "Timed" : `Measured${s.unitLabel ? ` in ${s.unitLabel}` : ""}`}, ${s.attempts > 1 ? `${s.take} of ${s.attempts} attempts, ` : ""}${describeAward(s.award)}`;
    case "placing":
      return `Finishing places, ${describeAward(s.award)}`;
    case "tournament":
      return `Tournament: win ${num(s.win)}, draw ${num(s.draw)}, loss ${num(s.loss)}${s.table.length ? `, bonus ${s.table.join(", ")}` : ""}`;
  }
}

export function download(name: string, content: string, type = "application/json"): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const fileStamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}`;
};

/** Safe to open in a spreadsheet: a team called "=1+1" stays text. */
export function csv(rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    const t = typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v);
    return /[",\n\r]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t;
  };
  return `﻿${rows.map((r) => r.map(cell).join(",")).join("\r\n")}`;
}
