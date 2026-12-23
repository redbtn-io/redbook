import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/redorg", () => ({}));
vi.mock("@/lib/seed", () => ({}));
vi.mock("@/lib/migrations", () => ({}));

import { orgRefFromRequest } from "@/lib/api";
import { rememberBook } from "@/lib/org-cookie";
import { send } from "@/lib/send";

/**
 * A page opened through an `?org=` link showed one book and saved into
 * another: writes named no book, so the API fell back to the remembered one.
 */
afterEach(() => vi.unstubAllGlobals());

describe("a write from a page", () => {
  it("lands in the book on screen, whatever book is remembered", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    for (const [method, body] of [["POST", { name: "Acme" }], ["PATCH", { done: true }], ["DELETE"]] as const) {
      await send("org-on-screen", "/api/clients", method, body);
      const [url, init] = fetchMock.mock.lastCall!;
      const headers = new Headers(init.headers);
      headers.set("cookie", "redbook_org=org-remembered");
      const request = new Request(`https://book.example.com${url}`, { ...init, headers });
      expect(orgRefFromRequest(request)).toBe("org-on-screen");
      expect(request.method).toBe(method);
    }
  });
});

describe("rememberBook", () => {
  it("stores the book where the server looks for it", () => {
    const page = { cookie: "" };
    vi.stubGlobal("document", page);
    rememberBook("org-on-screen");
    const request = new Request("https://book.example.com/", {
      headers: { cookie: page.cookie.split(";")[0] },
    });
    expect(orgRefFromRequest(request)).toBe("org-on-screen");
  });
});
