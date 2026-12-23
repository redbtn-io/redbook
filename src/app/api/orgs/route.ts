import { json, withOrg } from "@/lib/api";

/**
 * The books this caller can open, and which one is active. Sourced from
 * redOrg's access check, so it doubles as the authoritative answer to "what am I
 * allowed to see?".
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return withOrg(request, async ({ membership, memberships }) =>
    json({ activeOrgId: membership.orgId, activeBookId: membership.bookId, orgs: memberships }),
  );
}
