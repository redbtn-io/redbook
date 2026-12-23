"use client";

import { createContext, useContext, useEffect } from "react";

import { rememberBook } from "@/lib/org-cookie";
import { send } from "@/lib/send";

const ActiveBookContext = createContext<{ bookId: string; canEdit: boolean } | null>(null);

/**
 * Tells everything inside it which book the server rendered.
 *
 * An `?org=` link picks the book for that one page. It also has to become the
 * remembered book, because the links on the page carry no `?org=`: without
 * this, opening a client from such a page looked for it in the default book.
 */
export function ActiveBook({
  bookId,
  canEdit,
  children,
}: {
  bookId: string;
  canEdit: boolean;
  children: React.ReactNode;
}) {
  useEffect(() => rememberBook(bookId), [bookId]);
  return <ActiveBookContext value={{ bookId, canEdit }}>{children}</ActiveBookContext>;
}

function useActiveBook() {
  const book = useContext(ActiveBookContext);
  if (!book) throw new Error("This needs a page rendered inside a book");
  return book;
}

/** Whether to offer changes. The API refuses them regardless. */
export function useCanEdit(): boolean {
  return useActiveBook().canEdit;
}

/**
 * `send`, bound to the book on screen. The cookie is not enough for a write:
 * another tab may have switched books since this page was rendered.
 */
export function useSend() {
  const { bookId } = useActiveBook();
  return (url: string, method: "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown) =>
    send(bookId, url, method, body);
}
