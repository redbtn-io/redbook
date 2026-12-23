import "server-only";

import type { OrgMembership } from "@/lib/authz";
import { getConfig } from "@/lib/config";
import type { Client } from "@/lib/crm";
import { buildDueQueue, dayKey, type DueQueue } from "@/lib/pipeline";
import { listClients, listOpenFollowUps, summarizeClients, type ClientSummary } from "@/lib/repository";

export interface ClientWithStats extends Client {
  stats: ClientSummary;
}

/** The dashboard's data: the book, and what it owes people as of today. */
export async function loadDashboard(
  membership: OrgMembership,
): Promise<{ clients: ClientWithStats[]; queue: DueQueue; today: string }> {
  const { pipeline } = getConfig();
  const today = dayKey(new Date(), pipeline.timeZone);
  const [clients, summaries, followUps] = await Promise.all([
    listClients(membership),
    summarizeClients(membership),
    listOpenFollowUps(membership),
  ]);
  const withStats = clients.map((client) => ({
    ...client,
    stats: summaries.get(client.id) ?? {
      clientId: client.id,
      contactCount: 0,
      noteCount: 0,
      interactionCount: 0,
    },
  }));
  return { clients: withStats, queue: buildDueQueue(withStats, followUps, pipeline, today), today };
}
