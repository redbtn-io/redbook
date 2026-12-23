import { itemPrincipalForUser } from "@redbtn/redorg";

import { BookSharing, NewBook, type SharingRow } from "@/components/BookSharing";
import { Shell } from "@/components/Shell";
import { MembersView } from "@/components/MembersView";
import { requirePrincipal } from "@/lib/server-session";
import { resolvePageOrg } from "@/lib/active-org";
import { canInBook } from "@/lib/authz";
import { levelForPermissions } from "@/lib/book-access";
import { ensureMigrated } from "@/lib/migrations";
import {
  getOrgPermissions,
  listInvitableRoles,
  listOrgMembers,
  listOrgsForNewBook,
  listPendingMembers,
  loadBookSharing,
} from "@/lib/redorg";

export const dynamic = "force-dynamic";

/**
 * Who can open the active book, then the members and seats of its org, read from the shared
 * redOrg directory: real memberships, and separately the pending seats
 * that are still waiting for someone to sign in with the right email.
 */
export default async function MembersPage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string | string[] }>;
}) {
  const principal = await requirePrincipal("/members");
  const { org } = await searchParams;
  // Before the lookup: it is what tells redOrg about books that predate it.
  await ensureMigrated();
  const resolved = await resolvePageOrg(principal, org);
  if (!resolved) {
    return (
      <Shell email={principal.email}>
        <p className="text-text-secondary">You are not a member of any book yet.</p>
      </Shell>
    );
  }

  const { membership, memberships } = resolved;
  const orgId = membership.orgId;
  const canManageBook = canInBook(membership, "book:manage");
  const [members, pending, roles, permissions, sharing, newBookOrgs] = await Promise.all([
    listOrgMembers(orgId),
    listPendingMembers(orgId),
    listInvitableRoles(orgId),
    getOrgPermissions(orgId, principal.userId),
    canManageBook ? loadBookSharing(membership, principal) : null,
    listOrgsForNewBook(principal),
  ]);

  const grantOf = new Map(sharing?.grants.map((grant) => [grant.principal, grant.permissions]));
  const levelOf = (who: string) => levelForPermissions(grantOf.get(who) ?? []);
  const sharingRows: SharingRow[] = [
    ...members
      .filter((member) => member.status === "active")
      .map((member) => {
        const who = itemPrincipalForUser(member.userId);
        return {
          principal: who,
          label: member.name ?? member.email ?? "Unknown",
          detail: member.name ? (member.email ?? undefined) : undefined,
          level: levelOf(who),
          always: member.isOwner || member.roleSlugs.some((slug) => slug === "owner" || slug === "admin"),
        };
      }),
    ...(sharing?.teams ?? []).map((team) => ({
      principal: `team:${team.id}`,
      label: team.name,
      detail: "Team",
      level: levelOf(`team:${team.id}`),
    })),
  ];

  return (
    <Shell
      email={principal.email}
      book={membership}
      books={memberships}
      breadcrumb="Members"
    >
      <div className="space-y-6">
        {sharing ? (
          <BookSharing
            key={`${membership.bookId}:${membership.bookName}`}
            bookId={membership.bookId}
            bookName={membership.bookName}
            orgName={membership.orgName}
            visibility={sharing.visibility}
            rows={sharingRows}
          />
        ) : null}
        <MembersView
          orgId={orgId}
          bookId={membership.bookId}
          orgName={membership.orgName}
          currentUserId={principal.userId}
          members={members.map((member) => ({ ...member, email: member.email ?? "Unknown" }))}
          pendingSeats={pending.map((seat) => ({
            email: seat.email,
            roleSlug: seat.roleSlug ?? "member",
            createdAt: seat.createdAt,
          }))}
          roles={roles}
          canInvite={canManageBook && (membership.isOwner || permissions.includes("org:invite_members"))}
          canManage={membership.isOwner || permissions.includes("org:manage_members")}
        />
        {newBookOrgs.length > 0 ? <NewBook orgs={newBookOrgs} orgId={orgId} /> : null}
      </div>
    </Shell>
  );
}
