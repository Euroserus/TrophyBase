import type { Doc, Id, Member, PublishedResults, Role, TbEvent, Template } from "./types.ts";

/** Messages exchanged with a server. The Worker and the PC hub answer these identically. */

export interface Health {
  ok: true;
  kind: "cloud" | "hub";
  version: string;
  time: number;
  /** Set when creating competitions here needs an approved account. See docs/accounts.md. */
  accountNeeded: boolean;
}

export interface Me extends Member {
  id: Id;
}

export interface Session {
  token: string;
  compId: Id;
  code: string;
  name: string;
  me: Me;
}

export interface CreateRequest {
  name: string;
  code: string;
  owner: { name: string; username: string; password: string };
  docs: { entity: Doc["entity"]; key: string; data: unknown }[];
}

export type LoginRequest =
  | { code: string; username: string; password: string; label?: string }
  | { code: string; memberId: Id; secret: string; label?: string };

export interface SyncRequest {
  /** Opaque position from the previous answer; empty to start again. */
  cursor: string;
  events: TbEvent[];
}

export interface SyncResponse {
  cursor: string;
  /** Everything previously received is stale: the caller's access changed or the server was restored. */
  reset: boolean;
  /** The server lost history. Send every change made on this device again. */
  resend: boolean;
  more: boolean;
  docs: Doc[];
  acked: string[];
  rejected: { hlc: string; reason: string }[];
  me: Me;
  time: number;
}

export interface ReplicateRequest {
  cursor: string;
  events: TbEvent[];
}

export interface ReplicateResponse {
  cursor: string;
  resend: boolean;
  more: boolean;
  events: TbEvent[];
  acked: string[];
  time: number;
}

export interface MemberRequest {
  /** Absent to add somebody. */
  id?: Id;
  name: string;
  username: string;
  role: Role;
  activities?: string[];
  active: boolean;
  password?: string;
  /** Make a new QR badge. Any earlier badge stops working. */
  badge?: boolean;
}

export interface MemberResponse {
  id: Id;
  badgeSecret?: string;
}

export interface HistoryEntry extends TbEvent {
  receivedAt: number;
  /** Set when somebody else delivered it, for example from a backup file. */
  via?: Id;
}

export interface Quarantined {
  event: TbEvent;
  reason: string;
  receivedAt: number;
}

export interface PublicPage {
  name: string;
  results: PublishedResults | null;
}

export type TemplateCard = Omit<Template, "docs"> & { publishedAt: number };

/** Complete history of one competition. Restores losslessly on any node. */
export interface Backup {
  format: "trophybase.backup/1";
  compId: Id;
  code: string;
  name: string;
  exportedAt: number;
  events: TbEvent[];
}

/** Marks carried off a phone by hand when it cannot reach any server. */
export interface Outbox {
  format: "trophybase.outbox/1";
  compId: Id;
  from: string;
  exportedAt: number;
  events: TbEvent[];
}

export const CODE_PATTERN = /^[A-Z0-9]{3,12}$/;
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,31}$/;
export const MIN_PASSWORD = 6;
export const SYNC_PUSH_LIMIT = 200;
export const SYNC_PULL_LIMIT = 1000;
export const EVENT_SIZE_LIMIT = 256 * 1024;
