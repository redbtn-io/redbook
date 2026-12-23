import type { Db } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClientInput } from "@/lib/crm";
import {
  createClient,
  createFollowUp,
  createInteraction,
  deleteClient,
  deleteInteraction,
  getClient,
  listClients,
  listFollowUps,
  listInteractions,
  listOpenFollowUps,
  updateClient,
  updateFollowUp,
} from "@/lib/repository";
import { filterClients } from "@/lib/pipeline";
import { openTestDb } from "./stubs/test-db";

let db: Db;
let close: () => Promise<void>;
vi.mock("@/lib/mongo", () => ({ connectMongo: async () => db }));
beforeEach(async () => {
  ({ db, close } = await openTestDb());
});
afterEach(() => close());

const org = { bookId: "org-a", bookName: "A", permissions: ["book:view", "book:edit", "book:manage"], orgId: "org-a", orgName: "A", orgSlug: "a", isOwner: true };
const otherOrg = { bookId: "org-b", bookName: "B", permissions: ["book:view", "book:edit", "book:manage"], orgId: "org-b", orgName: "B", orgSlug: "b", isOwner: true };
const george = { userId: "george", email: "george@example.com", via: "cookie" as const };

const lead = (input: Partial<ClientInput> = {}) =>
  createClient(org, george, { name: "Acme", status: "prospect", tags: [], ...input });

describe("pipeline stage", () => {
  it("starts a new client in the default stage, with no interaction", async () => {
    const client = await lead();
    expect(client.pipelineStage).toBe("gathered");
    expect(await listInteractions(org, client.id)).toEqual([]);
  });

  it("writes one interaction per move, naming the stage by its label", async () => {
    const client = await lead();
    const moved = await updateClient(org, george, client.id, { pipelineStage: "replied" });
    expect(moved?.pipelineStage).toBe("replied");
    await updateClient(org, george, client.id, { pipelineStage: "call_done" });

    const interactions = await listInteractions(org, client.id);
    expect(interactions.map((entry) => entry.subject).sort()).toEqual([
      "Stage moved to Call done.",
      "Stage moved to Replied.",
    ]);
    expect(interactions.every((entry) => entry.createdBy === "george")).toBe(true);
    // This is the lead's new last touch, so it has to be dated now.
    expect(Date.now() - Date.parse(interactions[0].occurredAt)).toBeLessThan(60_000);
  });

  it("writes nothing when the stage did not change", async () => {
    const client = await lead();
    await updateClient(org, george, client.id, { pipelineStage: "gathered", name: "Acme Health" });
    await updateClient(org, george, client.id, { status: "active" });
    expect(await listInteractions(org, client.id)).toEqual([]);
  });

  it("cannot move another org's client", async () => {
    const client = await lead();
    expect(await updateClient(otherOrg, george, client.id, { pipelineStage: "scoped" })).toBeNull();
    expect((await getClient(org, client.id))?.pipelineStage).toBe("gathered");
    expect(await listInteractions(org, client.id)).toEqual([]);
  });

  it("undoes the move when its interaction cannot be written", async () => {
    const client = await lead();
    const real = db;
    const failing = {
      collection: (name: string) =>
        name === "interactions"
          ? {
              insertOne: async () => {
                throw new Error("write failed");
              },
            }
          : real.collection(name),
    };
    db = failing as unknown as Db;
    const move = updateClient(org, george, client.id, { pipelineStage: "scoped" });
    await expect(move).rejects.toThrow("write failed");
    db = real;
    expect((await getClient(org, client.id))?.pipelineStage).toBe("gathered");
  });
});

describe("two books in one org", () => {
  const second = { ...org, bookId: "book-2", bookName: "Second" };

  it("never share a record", async () => {
    const first = await lead({ name: "First" });
    const other = await createClient(second, george, { name: "Other", status: "prospect", tags: [] });
    await createFollowUp(second, george, other.id, { text: "Call", done: false });

    expect((await listClients(org)).map((client) => client.name)).toEqual(["First"]);
    expect((await listClients(second)).map((client) => client.name)).toEqual(["Other"]);
    expect(await listOpenFollowUps(org)).toEqual([]);
    expect(await getClient(org, other.id)).toBeNull();
    expect(await updateClient(second, george, first.id, { name: "Taken" })).toBeNull();
    expect(await deleteClient(second, first.id)).toBe(false);
  });

  it("leaves records from before book ids with the first book", async () => {
    await db.collection("clients").insertOne({ orgId: "org-a", name: "Old", status: "active", pipelineStage: "recurring" });
    expect((await listClients(org)).map((client) => client.name)).toEqual(["Old"]);
    expect(await listClients(second)).toEqual([]);
  });
});

describe("client fields", () => {
  it("filters stored clients by owner and stage to exactly the right ones", async () => {
    await lead({ name: "A", owner: "george" });
    await lead({ name: "B", owner: "dana" });
    await lead({ name: "C", owner: "george", pipelineStage: "scoped" });
    await createClient(otherOrg, george, { name: "Z", status: "prospect", tags: [], owner: "george" });

    const names = async (filter: Parameters<typeof filterClients>[1]) =>
      filterClients(await listClients(org), filter).map((client) => client.name);
    expect(await names({ owner: "george" })).toEqual(["A", "C"]);
    expect(await names({ stage: "gathered" })).toEqual(["A", "B"]);
    expect(await names({ owner: "george", stage: "scoped" })).toEqual(["C"]);
  });

  it("reads a blank ARR the same whether it was never set, cleared, or stored as null", async () => {
    const never = await lead();
    const cleared = await lead({ arr: 500 });
    await updateClient(org, george, cleared.id, { arr: undefined });
    const { insertedId } = await db
      .collection("clients")
      .insertOne({ orgId: "org-a", name: "Old", status: "active", pipelineStage: "recurring", arr: null });

    for (const id of [never.id, cleared.id, String(insertedId)]) {
      expect((await getClient(org, id))?.arr).toBeUndefined();
    }
    const zero = await lead({ arr: 0 });
    expect((await getClient(org, zero.id))?.arr).toBe(0);
  });
});

describe("follow-ups", () => {
  it("stamps completion once, and clears it when reopened", async () => {
    const client = await lead();
    const created = await createFollowUp(org, george, client.id, { text: "Send deck", done: false });
    expect(created.completedAt).toBeUndefined();

    const done = await updateFollowUp(org, created.id, { done: true });
    expect(done?.done).toBe(true);
    expect(done?.completedAt).toBeTruthy();
    expect((await updateFollowUp(org, created.id, { done: true }))?.completedAt).toBe(done?.completedAt);
    expect(await listOpenFollowUps(org)).toEqual([]);

    const reopened = await updateFollowUp(org, created.id, { done: false });
    expect(reopened?.completedAt).toBeUndefined();
    expect(await listOpenFollowUps(org)).toHaveLength(1);
  });

  it("stays inside its org", async () => {
    const client = await lead();
    const created = await createFollowUp(org, george, client.id, { text: "Send deck", done: false });
    expect(await updateFollowUp(otherOrg, created.id, { done: true })).toBeNull();
    expect(await listOpenFollowUps(otherOrg)).toEqual([]);
  });

  it("is not itself a touch, so adding one does not quiet a nudge", async () => {
    const client = await lead();
    await createFollowUp(org, george, client.id, { text: "Send deck", done: false });
    expect(await listInteractions(org, client.id)).toEqual([]);
  });

  it("comes back with the interaction it was logged on, and goes with it or its client", async () => {
    const client = await lead();
    const interaction = await createInteraction(org, george, client.id, {
      type: "call",
      subject: "Intro",
      occurredAt: "2026-12-01T12:00:00.000Z",
      participants: [],
      followUps: ["Send deck", { text: "Book demo", dueDate: "2026-12-20T00:00:00.000Z", done: false }],
    });
    const direct = await createFollowUp(org, george, client.id, { text: "Direct", done: false });

    const [listed] = await listInteractions(org, client.id);
    expect(listed.followUps.map((followUp) => followUp.text)).toEqual(["Book demo", "Send deck"]);

    await deleteInteraction(org, interaction.id);
    expect((await listFollowUps(org, client.id)).map((followUp) => followUp.id)).toEqual([direct.id]);

    await deleteClient(org, client.id);
    expect(await listOpenFollowUps(org)).toEqual([]);
  });
});
