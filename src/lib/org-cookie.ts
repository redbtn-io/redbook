/**
 * The cookie that remembers which book a user was last working in. Kept in
 * its own module because both the server (book resolution) and the client
 * (the switcher) need the name, and neither should import the other's
 * world to get it. The name predates books having ids; an org's first book has the
 * org's id, so cookies set before then still open the same book.
 */
export const ORG_COOKIE = "redbook_org";

/** Make a book the remembered one, for every later page and request. Browser only. */
export function rememberBook(bookId: string): void {
  document.cookie = `${ORG_COOKIE}=${encodeURIComponent(bookId)}; path=/; max-age=31536000; samesite=lax`;
}
