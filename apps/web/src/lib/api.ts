import type { Health, Id } from "@trophybase/core";

/** A refusal from the server, with a message fit to show. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The server could not be reached at all. */
export class Unreachable extends Error {
  constructor() {
    super("No connection to the server.");
  }
}

interface Options {
  token?: string;
  body?: unknown;
  method?: string;
  headers?: Record<string, string>;
  timeout?: number;
}

export async function api<T>(path: string, o: Options = {}): Promise<T> {
  let response: Response;
  let text: string;
  const raw = o.body instanceof Blob;
  try {
    response = await fetch(path, {
      method: o.method ?? (o.body === undefined ? "GET" : "POST"),
      headers: {
        // No other website can send this, so the scoring PC knows that the request is ours.
        "x-trophybase": "1",
        ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
        ...(o.body === undefined || raw ? {} : { "content-type": "application/json" }),
        ...o.headers,
      },
      body: o.body === undefined ? undefined : raw ? (o.body as Blob) : JSON.stringify(o.body),
      signal: AbortSignal.timeout(o.timeout ?? 20_000),
      cache: "no-store",
    });
    text = await response.text();
  } catch {
    throw new Unreachable();
  }
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    // Hotel and campsite Wi-Fi often answers everything with its own sign-in page.
    throw new Unreachable();
  }
  if (!response.ok) throw new ApiError(response.status, body?.error ?? "server", body?.message ?? "The server refused.");
  return body as T;
}

export type HubHealth = Health & { local?: boolean; comps?: { code: string; name: string }[] };

let health: Promise<HubHealth> | null = null;
/** What kind of server this page came from. Asked once, and again after a failure. */
export function serverInfo(): Promise<HubHealth> {
  health ??= api<HubHealth>("/api/health", { timeout: 6000 }).catch((e) => {
    health = null;
    throw e;
  });
  return health;
}

export interface CloudStatus {
  url: string;
  lastOk: number | null;
  error: string | null;
  upToDate: boolean;
}

export interface HubDevice {
  name: string;
  /** "iPhone", "Windows PC" */
  kind: string;
  /** On the scoring PC itself. */
  here: boolean;
  online: boolean;
  seen: number;
}

export interface HubInfo {
  addresses: string[];
  dataDir: string;
  backupDir: string;
  extraBackupDir: string | null;
  backupError: string | null;
  lastBackup: number | null;
  comps: { id: Id; code: string; name: string; cloud: CloudStatus | null; devices: HubDevice[] }[];
}

/** Controls that only work in a browser or window on the scoring PC itself. */
export function hub<T = HubInfo>(path: string, body?: unknown): Promise<T> {
  return api<T>(`/hub/${path}`, { body, timeout: 180_000 });
}

/** Asks for a folder in the usual window for that. Only in the desktop app, and people may take their time. */
export async function pickFolder(): Promise<string | null> {
  return (await api<{ folder: string | null }>("/hub/folder", { body: {}, timeout: 3_600_000 })).folder;
}

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
