import { hex, sameText } from "./secrets.ts";

/** Signing in with Google: authorization code flow with PKCE. */

export interface GoogleConfig {
  id: string;
  secret: string;
  authUrl: string;
  tokenUrl: string;
}

/** What the browser carries in a cookie while the person is at Google. */
export interface Flow {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
}

export interface GooglePerson {
  sub: string;
  email: string;
  name: string;
}

const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
/** Seconds that Google's clock and ours may differ. */
const SKEW = 60;

const enc = new TextEncoder();
const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (s: string) =>
  new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));

export function newFlow(next: string): Flow {
  const secret = () => hex(crypto.getRandomValues(new Uint8Array(32)));
  return { state: secret(), nonce: secret(), verifier: secret(), next };
}

export const packFlow = (f: Flow) => toBase64Url(enc.encode(JSON.stringify(f)));

export function unpackFlow(text: string | null, state: string | null): Flow | null {
  try {
    const f = JSON.parse(fromBase64Url(text ?? "")) as Flow;
    const whole = [f.state, f.nonce, f.verifier].every((x) => typeof x === "string" && x.length === 64);
    return whole && sameText(state ?? "", f.state) ? f : null;
  } catch {
    return null;
  }
}

export async function googleUrl(g: GoogleConfig, flow: Flow, redirect: string): Promise<string> {
  const url = new URL(g.authUrl);
  const challenge = toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(flow.verifier))));
  for (const [k, v] of Object.entries({
    client_id: g.id,
    redirect_uri: redirect,
    response_type: "code",
    scope: "openid email profile",
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  })) {
    url.searchParams.set(k, v);
  }
  return url.href;
}

/** Trade the code for who it is. Throws when anything at all is not as it should be. */
export async function googlePerson(g: GoogleConfig, flow: Flow, code: string, redirect: string, now: number): Promise<GooglePerson> {
  const r = await fetch(g.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: g.id,
      client_secret: g.secret,
      redirect_uri: redirect,
      code_verifier: flow.verifier,
    }).toString(),
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (r.status !== 200) throw new Error(`Google's token endpoint answered ${r.status}`);
  const { id_token } = (await r.json()) as { id_token?: unknown };
  // It came from Google itself over TLS, so its signature adds nothing (OpenID Connect Core 3.1.3.7).
  const claims = JSON.parse(fromBase64Url(String(id_token).split(".")[1] ?? "")) as Record<string, unknown>;
  const seconds = now / 1000;
  const check = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`Google's answer has the wrong ${what}`);
  };
  check(ISSUERS.includes(claims.iss as string), "iss");
  check(claims.aud === g.id, "aud");
  check(claims.azp === undefined || claims.azp === g.id, "azp");
  check(typeof claims.exp === "number" && claims.exp > seconds - SKEW, "exp");
  check(typeof claims.iat === "number" && claims.iat < seconds + 5 * SKEW, "iat");
  check(typeof claims.nonce === "string" && sameText(claims.nonce, flow.nonce), "nonce");
  check(typeof claims.sub === "string" && claims.sub.length > 0 && claims.sub.length <= 255, "sub");
  check(claims.email_verified === true, "email_verified");
  check(typeof claims.email === "string", "email");
  return { sub: claims.sub as string, email: claims.email as string, name: typeof claims.name === "string" ? claims.name : "" };
}
