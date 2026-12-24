import type { Id, TbEvent } from "@trophybase/core";
import type { SavedSession } from "./db.ts";

/**
 * Taking marks to the scoring PC when neither has internet. The app on the phone was installed from
 * the cloud's https address, and browsers will not let such a page send anything to a plain local
 * address. They do allow following a link, so the marks travel inside one. The part after # stays in
 * the browser until the PC's own page reads it and saves the marks.
 */
export interface Handover {
  compId: Id;
  code: string;
  name: string;
  username: string;
  token: string;
  events: TbEvent[];
}

/** Longest link every phone browser copes with. */
const LONGEST = 60_000;

async function through(data: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer());
}

export async function pack(h: Handover): Promise<string> {
  const bytes = await through(new TextEncoder().encode(JSON.stringify(h)), new CompressionStream("deflate-raw"));
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function unpack(text: string): Promise<Handover> {
  const raw = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = await through(Uint8Array.from(raw, (c) => c.charCodeAt(0)), new DecompressionStream("deflate-raw"));
  const h = JSON.parse(new TextDecoder().decode(bytes)) as Handover;
  if (!h.compId || !Array.isArray(h.events)) throw new Error("incomplete");
  return h;
}

/** "192.168.137.1", with or without http:// and port, as a full address. */
export function pcAddress(typed: string): string | null {
  const m = /^(?:http:\/\/)?([a-z0-9.-]+)(?::(\d{2,5}))?\/?$/i.exec(typed.trim());
  return m ? `http://${m[1]}:${m[2] ?? 4780}` : null;
}

export async function handoverLink(address: string, s: SavedSession, events: TbEvent[]): Promise<string> {
  const packed = await pack({ compId: s.compId, code: s.code, name: s.name, username: s.me.username, token: s.token, events });
  if (packed.length > LONGEST) throw new Error("There are too many marks for one link. Save them to a file and send that to the PC instead.");
  return `${address}/handover#${packed}`;
}
