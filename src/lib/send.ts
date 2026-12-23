/**
 * A JSON write from the browser, with the API's own message when it refuses.
 *
 * `orgId` is the book on screen, and is required so no write can leave the
 * server to guess: with no `x-org` header it falls back to the remembered
 * book, then the default one, and the record lands there. Components get this
 * bound to their page's book from `useSend`.
 */
export async function send(
  orgId: string,
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(url, {
      method,
      headers: { "x-org": orgId, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.ok) return { ok: true };
    const payload = await response.json().catch(() => ({}));
    return { ok: false, error: payload.error ?? "Request failed" };
  } catch {
    return { ok: false, error: "Could not reach the server" };
  }
}
