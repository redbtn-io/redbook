import type { Db } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { countClients, createClient, deleteClient, listClients } from "@/lib/repository";
import { ensureSeeded } from "@/lib/seed";
import { openTestDb } from "./stubs/test-db";

/**
 * The seeded-once rule through the real repository and a database.
 * `seed-once.test.ts` checks the decisions with the repository mocked, which
 * cannot show that the marker survives the clients being deleted.
 */
let db: Db;
let close: () => Promise<void>;
vi.mock("@/lib/mongo", () => ({ connectMongo: async () => db }));
beforeEach(async () => {
  ({ db, close } = await openTestDb());
  await db.collection("seed_state").createIndex?.({ orgId: 1 }, { unique: true });
});
afterEach(() => close());

const org = { bookId: "org-a", bookName: "A", permissions: ["book:view", "book:edit", "book:manage"], orgId: "org-a", orgName: "A", orgSlug: "a", isOwner: true };
const otherOrg = { bookId: "org-b", bookName: "B", permissions: ["book:view", "book:edit", "book:manage"], orgId: "org-b", orgName: "B", orgSlug: "b", isOwner: true };
const george = { userId: "george", email: "george@example.com", via: "cookie" as const };

async function deleteEveryClient() {
  for (const client of await listClients(org)) await deleteClient(org, client.id);
}

describe("the seed marker", () => {
  it("seeds a new book once, and not again after every client is deleted", async () => {
    expect(await ensureSeeded(org, george)).toBe(true);
    expect(await countClients(org)).toBeGreaterThan(0);

    await deleteEveryClient();
    expect(await ensureSeeded(org, george)).toBe(false);
    expect(await countClients(org)).toBe(0);
  });

  it("keeps a book empty from its first visit when the marker is already there", async () => {
    await db.collection("seed_state").insertOne({
      orgId: org.orgId,
      seededAt: "2026-12-23T00:00:00.000Z",
      seededBy: "set aside for real clients",
    });
    expect(await ensureSeeded(org, george)).toBe(false);
    expect(await countClients(org)).toBe(0);
    // Another org's marker says nothing about this one.
    expect(await ensureSeeded(otherOrg, george)).toBe(true);
  });

  it("marks a book that predates the marker, so emptying it later is safe", async () => {
    await createClient(org, george, { name: "Acme", status: "prospect", tags: [] });
    expect(await ensureSeeded(org, george)).toBe(false);

    await deleteEveryClient();
    expect(await ensureSeeded(org, george)).toBe(false);
    expect(await countClients(org)).toBe(0);
  });

  it("seeds once when two first visits arrive together", async () => {
    const results = await Promise.all([ensureSeeded(org, george), ensureSeeded(org, george)]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });
});
