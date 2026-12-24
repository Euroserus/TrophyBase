import type { Cred } from "../types.ts";

/**
 * Must match crates/hub/src/secrets.rs: password hashes travel between the cloud and the PC, so
 * that anyone can sign in on either. Workers refuse more than 100 000 iterations.
 */
export const ITERATIONS = 100_000;

const enc = new TextEncoder();
export const hex = (bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));

export async function sha256(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

async function derive(password: string, salt: string, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, [
    "deriveBits",
  ]);
  return hex(
    await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unhex(salt), iterations }, key, 256),
  );
}

export async function hashPassword(password: string): Promise<Pick<Cred, "salt" | "iterations" | "hash">> {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return { salt, iterations: ITERATIONS, hash: await derive(password, salt, ITERATIONS) };
}

export async function checkPassword(password: string, cred: Cred): Promise<boolean> {
  if (!cred.hash) return false;
  return sameText(await derive(password, cred.salt, cred.iterations), cred.hash);
}

/** Constant-time comparison. */
export function sameText(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return diff === 0;
}
