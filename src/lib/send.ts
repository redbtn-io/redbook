/**
 * A JSON write from the browser, with the API's own message when it refuses.
 *
 * `bookId` is the book on screen, and is required so no write can leave the
 * server to guess: with no `x-org` header it falls back to the remembered
 * book, then the default one, and the record lands there. Components get this
 * bound to their page's book from `useSend`.
 * The header keeps its old name because tools outside this app send it too.
 */
export async function send(
  bookId: string,
  url: string,
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  body?: unknown,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(url, {
      method,
      headers: { "x-org": bookId, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.ok) return { ok: true };
    const payload = await response.json().catch(() => ({}));
    return { ok: false, error: payload.error ?? "Request failed" };
  } catch {
    return { ok: false, error: "Could not reach the server" };
  }
}
