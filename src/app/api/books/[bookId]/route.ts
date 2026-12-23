import { errorResponse, json, readJsonBody, withBook } from "@/lib/api";
import { MAX_BOOK_NAME } from "@/lib/book-access";
import { bookRef, getRedOrg } from "@/lib/redorg";

export const dynamic = "force-dynamic";

/** Rename a book, or change whether its whole org can open it. */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ bookId: string }> },
): Promise<Response> {
  const { bookId } = await params;
  return withBook(request, bookId, async ({ principal }) => {
    const body = await readJsonBody(request);
    if (!body.ok) return errorResponse(400, body.error);
    const value = (body.value ?? {}) as { name?: unknown; visibility?: unknown };
    const change: { name?: string; visibility?: "org" | "private" } = {};
    if (value.name !== undefined) {
      const name = typeof value.name === "string" ? value.name.trim() : "";
      if (!name || name.length > MAX_BOOK_NAME) {
        return errorResponse(400, `A book needs a name of up to ${MAX_BOOK_NAME} characters`);
      }
      change.name = name;
    }
    if (value.visibility !== undefined) {
      if (value.visibility !== "private" && value.visibility !== "org") {
        return errorResponse(400, "visibility must be private or org");
      }
      change.visibility = value.visibility;
    }
    if (Object.keys(change).length === 0) return errorResponse(400, "Nothing to change");
    const item = await getRedOrg().updateItem(bookRef(bookId), change, principal.userId);
    return json({ bookId, name: item.name, visibility: item.visibility });
  });
}
