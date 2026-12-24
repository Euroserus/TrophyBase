import { expect, test } from "vitest";
import { encrypted, secured } from "../src/web.ts";

test("plain http is only for this very PC", () => {
  expect(encrypted(new URL("http://trophybase.org/r/KT27?a=1"))).toBe("https://trophybase.org/r/KT27?a=1");
  expect(encrypted(new URL("http://www.trophybase.org/api/login"))).toBe("https://www.trophybase.org/api/login");
  expect(encrypted(new URL("http://localhost.evil.example/"))).toBe("https://localhost.evil.example/");
  for (const fine of ["https://trophybase.org/", "http://localhost:8787/", "http://127.0.0.1:8799/api/health", "http://[::1]:8787/"]) {
    expect(encrypted(new URL(fine)), fine).toBeNull();
  }
});

test("on https browsers are told to stay there, and pages keep to themselves", () => {
  const page = (path: string, type = "text/html; charset=utf-8", site = "https://trophybase.org") =>
    secured(new Response("", { headers: { "content-type": type } }), new URL(path, site)).headers;
  const home = page("/");
  expect(home.get("strict-transport-security")).toBe("max-age=31536000");
  expect(home.get("content-security-policy")).toContain("connect-src 'self' wss://trophybase.org;");
  expect(home.get("content-security-policy")).toContain("script-src 'self';");
  expect(home.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  for (const path of ["/reset", "/RESET", "/Verify/", "/link?code=ABCD-EFGH"]) expect(page(path).get("referrer-policy"), path).toBe("no-referrer");
  expect(page("/links").get("referrer-policy")).not.toBe("no-referrer");
  const data = page("/api/health", "application/json");
  expect([data.get("x-content-type-options"), data.get("content-security-policy")]).toEqual(["nosniff", null]);
  expect(page("/", undefined, "http://localhost:8787").get("strict-transport-security")).toBeNull();
});
