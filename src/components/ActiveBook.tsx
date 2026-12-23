"use client";

import { createContext, useContext, useEffect } from "react";

import { rememberOrg } from "@/lib/org-cookie";
import { send } from "@/lib/send";

const ActiveBookContext = createContext<string | null>(null);

/**
 * Tells everything inside it which book the server rendered.
 *
 * An `?org=` link picks the book for that one page. It also has to become the
 * remembered book, because the links on the page carry no `?org=`: without
 * this, opening a client from such a page looked for it in the default book.
 */
export function ActiveBook({ orgId, children }: { orgId: string; children: React.ReactNode }) {
  useEffect(() => rememberOrg(orgId), [orgId]);
  return <ActiveBookContext value={orgId}>{children}</ActiveBookContext>;
}

/**
 * `send`, bound to the book on screen. The cookie is not enough for a write:
 * another tab may have switched books since this page was rendered.
 */
export function useSend() {
  const orgId = useContext(ActiveBookContext);
  if (!orgId) throw new Error("useSend needs a page rendered inside a book");
  return (url: string, method: "POST" | "PATCH" | "DELETE", body?: unknown) =>
    send(orgId, url, method, body);
}
