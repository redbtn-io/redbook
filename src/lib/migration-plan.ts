import type { ClientStatus } from "@/lib/crm";
import { matchLegacyOwner, type MemberPerson } from "@/lib/members";

/**
 * What the Epic 3 migration does to one row, decided without touching a
 * database so every case can be tested directly. `migrations.ts` runs it.
 */

/**
 * The starting stage for a client that predates the pipeline. This is a
 * one-time reading of account health, not a standing link between the two
 * fields, which is why it lives here and not in pipeline config.
 */
const STAGE_FOR_STATUS: Record<ClientStatus, string> = {
  prospect: "gathered",
  active: "recurring",
  at_risk: "resting",
  churned: "resting",
};

export function stageForStatus(status: ClientStatus): string {
  return STAGE_FOR_STATUS[status] ?? "gathered";
}

export interface LegacyClient {
  status: ClientStatus;
  owner?: string | null;
}

/**
 * The stage, and the owner's old text set aside with a member linked when one
 * clearly matches. An owner that already is a member id (written through the
 * new API before this row was reached) is kept as the reference it is.
 */
export function planClientMigration(
  client: LegacyClient,
  members: readonly MemberPerson[],
): { $set: Record<string, string>; $unset?: { owner: "" } } {
  const $set: Record<string, string> = { pipelineStage: stageForStatus(client.status) };
  const text = client.owner?.trim();
  if (!text) return client.owner === undefined ? { $set } : { $set, $unset: { owner: "" } };
  if (members.some((member) => member.userId === text)) return { $set };

  $set.legacyOwner = client.owner as string;
  const match = matchLegacyOwner(text, members);
  if (match) return { $set: { ...$set, owner: match } };
  return { $set, $unset: { owner: "" } };
}

export interface LegacyInteraction {
  _id: unknown;
  orgId: string;
  clientId: string;
  createdBy: string;
  createdAt: string;
  followUps: string[];
  /** Strings already moved out of this interaction by an earlier run. */
  legacyFollowUps?: string[];
}

/**
 * One record per string, text untouched. Each is keyed by its position in
 * the interaction's full history of strings, so a run that died halfway
 * resumes without duplicating, and strings added later get fresh positions.
 */
export function planFollowUpMigration(interaction: LegacyInteraction) {
  const offset = interaction.legacyFollowUps?.length ?? 0;
  return interaction.followUps.map((text, index) => ({
    key: { interactionId: String(interaction._id), legacyIndex: offset + index },
    record: {
      orgId: interaction.orgId,
      clientId: interaction.clientId,
      createdBy: interaction.createdBy,
      createdAt: interaction.createdAt,
      updatedAt: interaction.createdAt,
      text,
      done: false,
    },
  }));
}
