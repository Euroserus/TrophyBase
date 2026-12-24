/** How the website travels: always encrypted, and never inside another site. */

const LOCAL = ["localhost", "127.0.0.1", "[::1]"];

/** The https address of a request that came without it. Null when it is fine as it is. */
export function encrypted(url: URL): string | null {
  if (url.protocol === "https:" || LOCAL.includes(url.hostname)) return null;
  return `https://${url.host}${url.pathname}${url.search}`;
}

/** These carry a secret or lead to one, so other sites learn nothing at all. */
const SECRET_PAGES = /^\/(reset|verify|link)(\/|$)/i;

/** crates/hub/src/web.rs sends the same rules. */
export function pageHeaders(url: URL): Record<string, string> {
  const socket = `${url.protocol === "https:" ? "wss" : "ws"}://${url.host}`; // older Safari does not count it as 'self'
  return {
    "content-security-policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      `connect-src 'self' ${socket}`,
      "form-action 'self'",
      "base-uri 'none'",
      "object-src 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "x-frame-options": "DENY",
    "referrer-policy": SECRET_PAGES.test(url.pathname) ? "no-referrer" : "strict-origin-when-cross-origin",
  };
}

export function secured(response: Response, url: URL): Response {
  if (response.status === 101) return response; // a WebSocket, which cannot be copied
  const out = new Response(response.body, response);
  out.headers.set("x-content-type-options", "nosniff");
  if (url.protocol === "https:") out.headers.set("strict-transport-security", "max-age=31536000");
  if (/^text\/html/i.test(out.headers.get("content-type") ?? "")) {
    for (const [name, value] of Object.entries(pageHeaders(url))) out.headers.set(name, value);
  }
  return out;
}
