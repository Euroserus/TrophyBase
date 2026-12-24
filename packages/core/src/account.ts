import type { Id } from "./types.ts";

/** Organisers' accounts on the website. See docs/accounts.md. */

export type AccountStatus = "pending" | "approved" | "blocked";

export interface Account {
  id: Id;
  name: string;
  email: string;
  /** Group, role or whatever helps an admin recognise them. */
  about: string;
  status: AccountStatus;
  /** A global admin: decides who may put competitions here, and can open every one of them. */
  admin: boolean;
  /** May say who the other administrators are. Everybody who is one, unless the server names somebody. */
  appoints: boolean;
  /** Named in the settings of the server, so nobody can take it away here. */
  permanent: boolean;
  /** They proved the address is theirs. */
  verified: boolean;
  hasPassword: boolean;
  hasGoogle: boolean;
  createdAt: number;
}

export interface AccountState {
  account: Account | null;
  methods: { google: boolean; mail: boolean };
}

export interface OnlineComp {
  id: Id;
  code: string;
  name: string;
  createdAt: number;
}

export interface LinkedDevice {
  id: Id;
  label: string;
  createdAt: number;
}

export interface DeviceStart {
  /** Secret: only the PC knows it. */
  deviceCode: string;
  /** Short, for people to type: ABCD-EFGH. */
  userCode: string;
  /** Where to type that code. It is never part of the address: a link must not do the typing. */
  url: string;
  expiresAt: number;
  /** Seconds between polls. */
  interval: number;
}

export type DevicePoll =
  | { status: "waiting" | "denied" | "expired" }
  | { status: "ready"; token: string; account: Pick<Account, "name" | "email" | "status"> };

export interface HubAccount {
  url: string | null;
  account: Pick<Account, "name" | "email" | "status"> | null;
  waiting: { userCode: string; url: string; expiresAt: number } | null;
  error: string | null;
}

export interface AdminAccount extends Account {
  lastSeen: number | null;
  comps: number;
}

export interface AdminComp extends OnlineComp {
  owner: Pick<Account, "id" | "name" | "email"> | null;
}

export interface AdminLogEntry {
  at: number;
  /** Who did it, as they were called then. */
  by: string;
  what: string;
}

export const MIN_ACCOUNT_PASSWORD = 10;

/** A place on this site to go to after signing in, or null for anything that could lead elsewhere. */
export function safePath(given: string | null | undefined): string | null {
  // Browsers drop tabs and newlines and read \ as /, so "/\t/evil.example" is an address elsewhere.
  const plain = /^\/(?![/\\])[^\\\s\x00-\x1f\x7f]*$/;
  if (!given || given.length > 500 || !plain.test(given)) return null;
  const url = new URL(given, "https://here.invalid");
  const path = url.pathname + url.search + url.hash;
  // Again, because "/.//evil.example" only turns into "//evil.example" once it is resolved.
  return url.origin === "https://here.invalid" && plain.test(path) && !path.startsWith("/api/") ? path : null;
}
