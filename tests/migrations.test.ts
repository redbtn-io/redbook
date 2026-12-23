import { ObjectId, type Db } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runMigrations } from "@/lib/migrations";
import { seedRecords } from "@/lib/seed";
import { openTestDb } from "./stubs/test-db";

// Only the org directory is stubbed; the migration itself is handed a database.
vi.mock("@/lib/redorg", () => ({ listOrgMembers: vi.fn(), isBookOrg: vi.fn() }));

const ORG = "6a7ddc827070ec26c2d39878";
const GEORGE = { userId: "69a27a90b0accebf74d573ff", name: "George", email: "george@example.com" };
const base = {
  orgId: ORG,
  createdBy: GEORGE.userId,
  createdAt: "2026-09-01T15:00:00.000Z",
  updatedAt: "2026-09-02T15:00:00.000Z",
};

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await openTestDb());
});
afterEach(() => close());

const migrate = () => runMigrations(db, async () => [GEORGE]);
const all = (name: string) => db.collection(name).find({}).toArray();

describe("client migration", () => {
  it("starts each client in the stage its health status implies", async () => {
    const statuses = ["prospect", "active", "at_risk", "churned"];
    await db.collection("clients").insertMany(
      statuses.map((status) => ({ ...base, name: status, status, tags: [] })),
    );

    expect((await migrate()).clients).toBe(4);

    const stages = Object.fromEntries((await all("clients")).map((c) => [c.name, c.pipelineStage]));
    expect(stages).toEqual({
      prospect: "gathered",
      active: "recurring",
      at_risk: "resting",
      churned: "resting",
    });
  });

  it("links an owner it recognizes and keeps the text of every one", async () => {
    await db.collection("clients").insertMany([
      { ...base, name: "by name", status: "active", owner: "george" },
      { ...base, name: "by email", status: "active", owner: "George@Example.com" },
      { ...base, name: "unknown", status: "active", owner: "Josh" },
      { ...base, name: "blank", status: "active", owner: null },
    ]);
    await migrate();

    const owners = Object.fromEntries((await all("clients")).map((c) => [c.name, [c.owner, c.legacyOwner]]));
    expect(owners).toEqual({
      "by name": [GEORGE.userId, "george"],
      "by email": [GEORGE.userId, "George@Example.com"],
      unknown: [undefined, "Josh"],
      blank: [undefined, undefined],
    });
  });

  it("changes nothing on a second run, including a stage someone has since moved", async () => {
    await db.collection("clients").insertOne({ ...base, name: "A", status: "prospect", owner: "George" });
    await migrate();
    await db.collection("clients").updateOne({ name: "A" }, { $set: { pipelineStage: "scoped" } });
    const before = await all("clients");

    expect(await migrate()).toEqual({ clients: 0, followUps: 0, stamped: 0 });
    expect(await all("clients")).toEqual(before);
    expect(before[0].updatedAt).toBe(base.updatedAt);
  });

  it("writes nothing when the member directory is down, so the next run can link owners", async () => {
    await db.collection("clients").insertOne({ ...base, name: "A", status: "prospect", owner: "George" });
    const outage = runMigrations(db, async () => {
      throw new Error("directory unavailable");
    });
    await expect(outage).rejects.toThrow("directory unavailable");
    expect((await all("clients"))[0].owner).toBe("George");

    await migrate();
    expect((await all("clients"))[0].owner).toBe(GEORGE.userId);
  });
});

describe("follow-up migration", () => {
  const interaction = (followUps: string[], extra = {}) => ({
    _id: new ObjectId(),
    ...base,
    clientId: "client-1",
    subject: "QBR",
    followUps,
    ...extra,
  });

  it("turns every string in the demo books into an open, undated, unassigned record", async () => {
    const strings = seedRecords().flatMap((record) =>
      record.interactions.map((entry) => entry.followUps as string[]),
    );
    const expected = strings.flat();
    expect(expected.length).toBeGreaterThan(0);
    await db.collection("interactions").insertMany(strings.map((list) => interaction(list)));

    expect((await migrate()).followUps).toBe(expected.length);

    const records = await all("follow_ups");
    expect(records.map((record) => record.text).sort()).toEqual([...expected].sort());
    for (const record of records) {
      expect(record).toMatchObject({ orgId: ORG, clientId: "client-1", done: false, createdAt: base.createdAt });
      expect(record).not.toHaveProperty("dueDate");
      expect(record).not.toHaveProperty("owner");
    }
  });

  it("keeps text exactly, duplicates included, and the originals on the interaction", async () => {
    const strings = ["  Call Dana, then Marcus  ", "Same", "Same"];
    await db.collection("interactions").insertOne(interaction(strings));
    await migrate();

    expect((await all("follow_ups")).map((record) => record.text).sort()).toEqual([...strings].sort());
    const [stored] = await all("interactions");
    expect(stored.legacyFollowUps).toEqual(strings);
    expect(stored).not.toHaveProperty("followUps");
  });

  it("adds nothing on a second run and does not reopen what was done", async () => {
    await db.collection("interactions").insertMany([interaction(["One", "Two"]), interaction([])]);
    await migrate();
    await db.collection("follow_ups").updateOne({ text: "One" }, { $set: { done: true } });

    expect((await migrate()).followUps).toBe(0);
    const done = Object.fromEntries((await all("follow_ups")).map((record) => [record.text, record.done]));
    expect(done).toEqual({ One: true, Two: false });
  });

  it("finishes a run that died halfway without duplicating", async () => {
    const half = interaction(["One", "Two"]);
    await db.collection("interactions").insertOne(half);
    await db.collection("follow_ups").insertOne({
      ...base,
      clientId: "client-1",
      interactionId: String(half._id),
      legacyIndex: 0,
      text: "One",
      done: false,
    });

    expect((await migrate()).followUps).toBe(1);
    expect((await all("follow_ups")).map((record) => record.text).sort()).toEqual(["One", "Two"]);
  });

  it("also moves strings an old container writes after the first run", async () => {
    const late = interaction(["One"]);
    await db.collection("interactions").insertOne(late);
    await migrate();
    await db.collection("interactions").updateOne({ _id: late._id }, { $set: { followUps: ["Late"] } });
    await migrate();

    expect((await all("follow_ups")).map((record) => record.text).sort()).toEqual(["Late", "One"]);
    expect((await all("interactions"))[0].legacyFollowUps).toEqual(["One", "Late"]);
  });
});

describe("book ids", () => {
  it("puts every older record in its org's first book, and leaves newer ones alone", async () => {
    await db.collection("notes").insertMany([
      { orgId: ORG, body: "old" },
      { orgId: ORG, bookId: "book-2", body: "new" },
    ]);
    expect((await migrate()).stamped).toBe(1);
    expect((await all("notes")).map((note) => note.bookId)).toEqual([ORG, "book-2"]);
    expect((await migrate()).stamped).toBe(0);
  });
});
