import { errorResponse, json, readJsonBody, withOrg } from "@/lib/api";
import { MAX_BOOK_NAME } from "@/lib/book-access";
import { createBook, listOrgsForNewBook } from "@/lib/redorg";

export const dynamic = "force-dynamic";

/** The books this caller can open, and the orgs where they can start another. */
export async function GET(request: Request): Promise<Response> {
  return withOrg(request, async ({ membership, memberships, principal }) =>
    json({
      activeBookId: membership.bookId,
      books: memberships,
      canCreateIn: await listOrgsForNewBook(principal),
    }),
  );
}

/** Start another book. It is private to its maker, the owner and admins unless they open it. */
export async function POST(request: Request): Promise<Response> {
  return withOrg(
    request,
    async ({ principal }) => {
      const body = await readJsonBody(request);
      if (!body.ok) return errorResponse(400, body.error);
      const value = (body.value ?? {}) as { orgId?: unknown; name?: unknown; visibility?: unknown };
      const name = typeof value.name === "string" ? value.name.trim() : "";
      if (!name || name.length > MAX_BOOK_NAME) {
        return errorResponse(400, `A book needs a name of up to ${MAX_BOOK_NAME} characters`);
      }
      const visibility = value.visibility ?? "private";
      if (visibility !== "private" && visibility !== "org") {
        return errorResponse(400, "visibility must be private or org");
      }
      const allowed = await listOrgsForNewBook(principal);
      if (!allowed.some((org) => org.orgId === value.orgId)) {
        return errorResponse(403, "You cannot start a book in this org");
      }
      return json({ bookId: await createBook(value.orgId as string, name, visibility, principal) }, 201);
    },
    // Someone who can only view the book on screen may still start their own.
    { needs: "book:view" },
  );
}
