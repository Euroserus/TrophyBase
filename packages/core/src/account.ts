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
  admin: boolean;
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
  /** Short, for people to compare: ABCD-EFGH. */
  userCode: string;
  /** Where to confirm it, with the code filled in. */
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
