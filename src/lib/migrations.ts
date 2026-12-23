import "server-only";

import type { Db, ObjectId } from "mongodb";

import { logInfo } from "@/lib/logging";
import type { MemberPerson } from "@/lib/members";
import {
  planClientMigration,
  planFollowUpMigration,
  type LegacyClient,
  type LegacyInteraction,
} from "@/lib/migration-plan";
import { connectMongo } from "@/lib/mongo";
import { listOrgMembers, registerExistingBooks } from "@/lib/redorg";

/**
 * The Epic 3 data migration: a pipeline stage and a member owner on every
 * client, and every follow-up string as its own record.
 *
 * There is no "has run" marker. Each step finds only rows still in the old
 * shape, so running it again is a no-op, two containers running it at once
 * converge, and rows an old container writes during a rolling deploy are
 * picked up by the next pass. `updatedAt` is left alone: nobody edited these.
 */

export interface MigrationResult {
  clients: number;
  followUps: number;
  /** Records given their book's id. */
  stamped: number;
}

const BOOK_COLLECTIONS = ["clients", "contacts", "notes", "interactions", "follow_ups"] as const;

export async function runMigrations(
  db: Db,
  membersOf: (orgId: string) => Promise<readonly MemberPerson[]>,
): Promise<MigrationResult> {
  const clients = db.collection<LegacyClient & { _id: ObjectId; orgId: string; pipelineStage?: string }>(
    "clients",
  );
  const result: MigrationResult = { clients: 0, followUps: 0, stamped: 0 };

  const membersByOrg = new Map<string, readonly MemberPerson[]>();
  for (const client of await clients.find({ pipelineStage: { $exists: false } }).toArray()) {
    let members = membersByOrg.get(client.orgId);
    if (!members) {
      members = await membersOf(client.orgId);
      membersByOrg.set(client.orgId, members);
    }
    // Stage and owner land in one write, so a row is never half migrated.
    const { modifiedCount } = await clients.updateOne(
      { _id: client._id, pipelineStage: { $exists: false } },
      planClientMigration(client, members),
    );
    result.clients += modifiedCount;
  }

  const interactions = db.collection<LegacyInteraction & { _id: ObjectId }>("interactions");
  const followUps = db.collection("follow_ups");
  for (const interaction of await interactions.find({ followUps: { $type: "string" } }).toArray()) {
    for (const { key, record } of planFollowUpMigration(interaction)) {
      const { upsertedCount } = await followUps.updateOne(key, { $setOnInsert: record }, { upsert: true });
      result.followUps += upsertedCount;
    }
    // The strings stay on the interaction under another name, as the record
    // of what was moved. Matching on the list just read means a string added
    // in between is left for the next pass instead of being dropped.
    await interactions.updateOne(
      { _id: interaction._id, followUps: interaction.followUps },
      {
        $set: { legacyFollowUps: [...(interaction.legacyFollowUps ?? []), ...interaction.followUps] },
        $unset: { followUps: "" },
      },
    );
  }

  // Before books had ids, an org was its book. Those records belong to the
  // org's first book, which has the org's id.
  for (const name of BOOK_COLLECTIONS) {
    const { modifiedCount } = await db
      .collection(name)
      .updateMany({ bookId: { $exists: false } }, [{ $set: { bookId: "$orgId" } }]);
    result.stamped += modifiedCount;
  }
  return result;
}

const RECHECK_MS = 10 * 60_000;
let checkedAt = 0;
let running: Promise<void> | null = null;

/**
 * Runs at boot and ahead of anything that reads CRM records (`withOrg` and the
 * two book pages), at most once per RECHECK_MS after a success. A failure is
 * thrown to the caller and retried on the next call: serving a half migrated
 * book would show follow-ups as missing.
 */
export function ensureMigrated(): Promise<void> {
  if (Date.now() - checkedAt < RECHECK_MS) return Promise.resolve();
  running ??= (async () => {
    try {
      const db = await connectMongo();
      // First, so nobody meets a book that redOrg does not know yet.
      await registerExistingBooks(await db.collection("clients").distinct("orgId"));
      const result = await runMigrations(db, (orgId) =>
        // Strict, because "no member matches" is permanent once written, and
        // a directory outage must not be mistaken for it.
        listOrgMembers(orgId, { strict: true }),
      );
      checkedAt = Date.now();
      if (result.clients > 0 || result.followUps > 0 || result.stamped > 0) logInfo("Migrated CRM records", { ...result });
    } finally {
      running = null;
    }
  })();
  return running;
}
