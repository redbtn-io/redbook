import type { Principal } from "@/lib/session";

/**
 * Authorization vocabulary for redBook.
 *
 * The access boundary is the BOOK. An org owns one or more books, and redOrg
 * decides who may view, edit or manage each one. Everyone with edit access
 * works on the same records: `createdBy` is authorship for audit, and is
 * deliberately NOT a permission check, because a CRM where a colleague cannot
 * edit a client you typed in is not a shared book.
 *
 * The invariant that matters: a book filter is only ever derived from access
 * already proven against redOrg for THIS principal, never from a request
 * parameter. A route that accepted `?org=` at face value would hand one
 * tenant's pipeline to anyone who guessed an id.
 */

export type AuthorizationDecision =
  | { allowed: true }
  | { allowed: false; status: 401 | 403; error: "Not authenticated" | "Forbidden" };

export type BookPermission = "book:view" | "book:edit" | "book:manage";

/** Access to one book, proven against redOrg. Only `resolveBooks` produces these. */
export interface OrgMembership {
  /** An org's first book has the org's own id, so old links and cookies still work. */
  bookId: string;
  bookName: string;
  /** What redOrg says this person may do in this book. */
  permissions: readonly string[];
  orgId: string;
  orgName: string;
  orgSlug: string;
  /** True when the principal owns the org. */
  isOwner: boolean;
}

export function requireAuthenticated(principal: Principal | null | undefined): AuthorizationDecision {
  return principal ? { allowed: true } : { allowed: false, status: 401, error: "Not authenticated" };
}

/**
 * Authorize access to an org. `memberships` must be the list resolved from
 * redOrg for this principal; that is the whole guarantee, which is why
 * callers get it from `resolveActiveOrg` rather than assembling one.
 */
export function requireOrgAccess(
  principal: Principal | null | undefined,
  orgId: string,
  memberships: readonly OrgMembership[],
): AuthorizationDecision {
  if (!principal) return { allowed: false, status: 401, error: "Not authenticated" };
  if (!orgId) return { allowed: false, status: 403, error: "Forbidden" };
  return memberships.some((membership) => membership.orgId === orgId)
    ? { allowed: true }
    : { allowed: false, status: 403, error: "Forbidden" };
}

export function canInBook(membership: OrgMembership, permission: BookPermission): boolean {
  return membership.permissions.includes(permission);
}

/**
 * Who may delete a client. It cascades to every contact, note, and
 * interaction under it, so it needs `book:manage` rather than ordinary
 * editing. The UI hides the action when this is false, and the DELETE route
 * refuses, so the rule does not depend on the client behaving.
 */
export function canDeleteClient(membership: OrgMembership): boolean {
  return canInBook(membership, "book:manage");
}

/** The fields that place a new record in its book. */
export function bookStamp(membership: OrgMembership): { orgId: string; bookId: string } {
  if (!membership?.orgId || !membership.bookId) {
    throw new Error("bookStamp called without proven access to a book");
  }
  return { orgId: membership.orgId, bookId: membership.bookId };
}

/**
 * The Mongo filter every CRM read and write must carry. Throws rather than
 * returning an unscoped filter: an accidental `{}` here would read every
 * tenant's records at once.
 *
 * Records written before books had ids carry no `bookId`. They belong to the
 * org's first book, whose id is the org's id, so only that book matches them.
 */
export function requireBookFilter(
  membership: OrgMembership | null | undefined,
): { orgId: string; bookId: string | { $in: Array<string | null> } } {
  if (!membership) throw new Error("requireBookFilter called without proven access to a book");
  const { orgId, bookId } = bookStamp(membership);
  return { orgId, bookId: bookId === orgId ? { $in: [bookId, null] } : bookId };
}

// ------------------------------------------------------- authorship helpers

/**
 * Authorship, retained from the original functions service. Used for
 * attribution and audit — never as the access boundary, which is org
 * membership above.
 */
export function ownsResource(principal: Principal | null | undefined, createdBy: string): boolean {
  return Boolean(principal && createdBy && principal.userId === createdBy);
}

export function requireOwnership(
  principal: Principal | null | undefined,
  createdBy: string,
): AuthorizationDecision {
  if (!principal) return { allowed: false, status: 401, error: "Not authenticated" };
  if (!ownsResource(principal, createdBy)) return { allowed: false, status: 403, error: "Forbidden" };
  return { allowed: true };
}
