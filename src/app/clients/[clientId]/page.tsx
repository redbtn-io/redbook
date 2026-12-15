import { notFound } from "next/navigation";

import { Shell } from "@/components/Shell";
import { ClientDetail } from "@/components/ClientDetail";
import { requirePrincipal } from "@/lib/server-session";
import { resolvePageOrg } from "@/lib/active-org";
import { canDeleteClient } from "@/lib/authz";
import { getConfig } from "@/lib/config";
import { memberOptions } from "@/lib/members";
import { ensureMigrated } from "@/lib/migrations";
import { dayKey } from "@/lib/pipeline";
import { getOrgPermissions, listOrgMembers } from "@/lib/redorg";
import {
  getClient,
  listContacts,
  listFollowUps,
  listInteractions,
  listNotes,
} from "@/lib/repository";

export const dynamic = "force-dynamic";

export default async function ClientPage({
  params,
  searchParams,
}: {
  params: Promise<{ clientId: string }>;
  searchParams: Promise<{ org?: string | string[] }>;
}) {
  const { clientId } = await params;
  const principal = await requirePrincipal(`/clients/${clientId}`);
  const { org } = await searchParams;
  const resolved = await resolvePageOrg(principal, org);
  if (!resolved) notFound();

  const { membership, memberships } = resolved;
  await ensureMigrated();
  const client = await getClient(membership, clientId);
  // Org-scoped lookup: another tenant's client is indistinguishable from one
  // that does not exist, which is the intended behaviour.
  if (!client) notFound();

  const { pipeline } = getConfig();
  const [contacts, notes, interactions, followUps, members, permissions] = await Promise.all([
    listContacts(membership, clientId),
    listNotes(membership, clientId),
    listInteractions(membership, clientId),
    listFollowUps(membership, clientId),
    listOrgMembers(membership.orgId),
    getOrgPermissions(membership.orgId, principal.userId),
  ]);

  return (
    <Shell
      email={principal.email}
      orgName={membership.orgName}
      orgCount={memberships.length}
      orgs={memberships}
      activeOrgId={membership.orgId}
      breadcrumb={client.name}
    >
      <ClientDetail
        client={client}
        contacts={contacts}
        notes={notes}
        interactions={interactions}
        followUps={followUps}
        members={memberOptions(members)}
        currentUserId={principal.userId}
        pipeline={pipeline}
        today={dayKey(new Date(), pipeline.timeZone)}
        canDelete={canDeleteClient(membership, permissions)}
      />
    </Shell>
  );
}
