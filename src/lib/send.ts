/** A JSON write from the browser, with the API's own message when it refuses. */
export async function send(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.ok) return { ok: true };
    const payload = await response.json().catch(() => ({}));
    return { ok: false, error: payload.error ?? "Request failed" };
  } catch {
    return { ok: false, error: "Could not reach the server" };
  }
}
