"use client";

import { rememberBook } from "@/lib/org-cookie";

export interface BookOption {
  bookId: string;
  label: string;
}

/**
 * Switch the active book without signing out. The choice is stored in a
 * cookie (the redSocial brand-selection pattern), so it survives reloads
 * and applies to every page opened after it, then the app reloads at the
 * root, because a client record from the previous book is not valid in the
 * new one.
 */
export function BookSwitcher({
  books,
  activeBookId,
}: {
  books: BookOption[];
  activeBookId: string;
}) {
  return (
    <select
      // Keyed by the resolved book and closed to form restoration, so the
      // browser can never resurrect a previous choice over the value the
      // server resolved for this render. What the switcher shows is the
      // book the page body rendered, on first paint, with no interaction.
      key={activeBookId}
      autoComplete="off"
      aria-label="Switch book"
      // min-w-0 and a mobile cap, never shrink-0: a native select sizes to
      // its longest option, names are email-shaped and long, and as a
      // shrink-0 flex item this one control used to set the whole page's
      // minimum width past a phone viewport. Constrained, it truncates
      // the shown name instead of widening the document.
      className="min-h-11 min-w-0 max-w-48 flex-1 rounded-md border border-border bg-bg-primary px-2 text-xs text-text-secondary sm:min-h-0 sm:max-w-72 sm:flex-none sm:py-0.5"
      value={activeBookId}
      onChange={(event) => {
        rememberBook(event.target.value);
        window.location.assign("/");
      }}
    >
      {books.map((book) => (
        <option key={book.bookId} value={book.bookId}>
          {book.label}
        </option>
      ))}
    </select>
  );
}
