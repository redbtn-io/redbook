import { errorResponse, json, readJsonBody, withBook } from "@/lib/api";
import { isAccessLevel, permissionsForLevel } from "@/lib/book-access";
import { bookRef, getRedOrg, loadBookSharing } from "@/lib/redorg";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ bookId: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { bookId } = await params;
  return withBook(request, bookId, async ({ membership, principal }) =>
    json(await loadBookSharing(membership, principal)),
  );
}

/** Set what one person or team may do in this book. `none` takes their access away. */
export async function PUT(request: Request, { params }: Params): Promise<Response> {
  const { bookId } = await params;
  return withBook(request, bookId, async ({ principal }) => {
    const body = await readJsonBody(request);
    if (!body.ok) return errorResponse(400, body.error);
    const { principal: who, level } = (body.value ?? {}) as { principal?: unknown; level?: unknown };
    if (typeof who !== "string" || !isAccessLevel(level)) {
      return errorResponse(400, "principal and level are required");
    }
    const redOrg = getRedOrg();
    if (level === "none") await redOrg.revokeItem(bookRef(bookId), who, principal.userId);
    else {
      await redOrg.grantItem(
        { ...bookRef(bookId), principal: who, permissions: permissionsForLevel(level) },
        principal.userId,
      );
    }
    return json({ principal: who, level });
  });
}
