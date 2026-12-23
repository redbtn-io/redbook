import { describe, expect, it } from "vitest";

import { loadRuntimeConfig, validateRuntimeConfig } from "@/lib/config";
import { validateClient, validateFollowUp, validateInteraction } from "@/lib/crm";
import { formatCurrency } from "@/lib/format";
import { matchLegacyOwner, memberOptions, ownerLabel } from "@/lib/members";
import {
  DEFAULT_PIPELINE,
  UNASSIGNED,
  buildDueQueue,
  dayKey,
  dueLabel,
  filterClients,
  nudgeFor,
  openPipelineTotal,
  queueForMember,
  stageLabel,
  sumMoney,
} from "@/lib/pipeline";

const TODAY = "2026-12-15";
const GEORGE = "69a27a90b0accebf74d573ff";
const DANA = "69a0b790a0ae8660290a78da";

describe("pipeline config", () => {
  const base = { MONGODB_URI: "mongodb://127.0.0.1:27017/redbook", JWT_SECRET: "s" };

  it("defaults to George's stages, open stages, and nudge windows", () => {
    const { pipeline } = loadRuntimeConfig({});
    expect(pipeline.stages.map((stage) => stage.label)).toEqual([
      "Gathered",
      "Replied",
      "Call done",
      "Scoped",
      "Started",
      "Recurring",
      "Resting",
    ]);
    expect(pipeline.openStages).toEqual(["gathered", "replied", "call_done", "scoped"]);
    expect([pipeline.firstNudgeDays, pipeline.finalNudgeDays]).toEqual([3, 10]);
  });

  it("takes every list and number from env", () => {
    const config = loadRuntimeConfig({
      ...base,
      REDBOOK_PIPELINE_STAGES: "new:New lead, won:Won, idle",
      REDBOOK_PIPELINE_DEFAULT_STAGE: "new",
      REDBOOK_PIPELINE_OPEN_STAGES: "new",
      REDBOOK_NUDGE_STAGES: "new",
      REDBOOK_PIPELINE_RESTING_STAGE: "idle",
      REDBOOK_FIRST_NUDGE_DAYS: "5",
      REDBOOK_FINAL_NUDGE_DAYS: "14",
    });
    expect(validateRuntimeConfig(config)).toEqual([]);
    expect(config.pipeline.stages[0]).toEqual({ key: "new", label: "New lead" });
    expect(stageLabel(config.pipeline, "idle")).toBe("idle");
    expect([config.pipeline.firstNudgeDays, config.pipeline.finalNudgeDays]).toEqual([5, 14]);
  });

  it("reports a config that contradicts itself instead of running on it", () => {
    const errors = (env: Record<string, string>) =>
      validateRuntimeConfig(loadRuntimeConfig({ ...base, ...env }));
    expect(errors({ REDBOOK_PIPELINE_OPEN_STAGES: "gathered,typo" })).toEqual([
      "REDBOOK_PIPELINE_OPEN_STAGES names unknown stages: typo",
    ]);
    expect(errors({ REDBOOK_FIRST_NUDGE_DAYS: "soon" })).not.toEqual([]);
    expect(errors({ REDBOOK_FINAL_NUDGE_DAYS: "2" })).toHaveLength(1);
    expect(errors({ REDBOOK_TIME_ZONE: "Mars/Olympus" })).toHaveLength(1);
  });
});

describe("validating pipeline fields", () => {
  it("accepts configured stages only", () => {
    const ok = validateClient({ pipelineStage: "scoped" }, { partial: true });
    expect(ok).toEqual({ ok: true, value: { pipelineStage: "scoped" } });
    expect(validateClient({ pipelineStage: "won" }, { partial: true }).ok).toBe(false);
    expect(validateClient({ pipelineStage: "" }, { partial: true }).ok).toBe(false);
    const custom = { partial: true, stages: [{ key: "won", label: "Won" }] };
    expect(validateClient({ pipelineStage: "won" }, custom).ok).toBe(true);
  });

  it("keeps expected value and close date optional and apart from ARR", () => {
    const result = validateClient({
      name: "Acme",
      expectedValue: "12000",
      expectedCloseDate: "2027-01-31",
    });
    expect(result.ok && result.value).toMatchObject({
      expectedValue: 12000,
      expectedCloseDate: "2027-01-31T00:00:00.000Z",
    });
    expect(result.ok && result.value.arr).toBeUndefined();
    expect(validateClient({ name: "Acme", expectedValue: -5 }).ok).toBe(false);
  });

  it("reads an emptied ARR as cleared, not as untouched and not as zero", () => {
    const cleared = validateClient({ arr: "" }, { partial: true });
    expect(cleared.ok && Object.keys(cleared.value)).toEqual(["arr"]);
    expect(cleared.ok && cleared.value.arr).toBeUndefined();
    const zero = validateClient({ arr: "0" }, { partial: true });
    expect(zero.ok && zero.value.arr).toBe(0);
  });

  it("validates a follow-up's text, date, and done mark", () => {
    const result = validateFollowUp({ text: " Send the deck ", dueDate: "2026-12-16" });
    expect(result).toEqual({
      ok: true,
      value: { text: "Send the deck", dueDate: "2026-12-16T00:00:00.000Z", done: false },
    });
    expect(validateFollowUp({}).ok).toBe(false);
    expect(validateFollowUp({ text: "" }, { partial: true }).ok).toBe(false);
    expect(validateFollowUp({ text: "x", dueDate: "soon" }).ok).toBe(false);
    expect(validateFollowUp({ done: "yes" }, { partial: true }).ok).toBe(false);
    expect(validateFollowUp({ done: true }, { partial: true })).toEqual({ ok: true, value: { done: true } });
  });

  it("takes dated follow-ups with an interaction, and refuses to replace the list later", () => {
    const result = validateInteraction({
      subject: "QBR",
      followUps: ["Send the deck", { text: "Price the SLA", dueDate: "2026-12-20", owner: GEORGE }],
    });
    expect(result.ok && result.value.followUps).toEqual([
      { text: "Send the deck", done: false },
      { text: "Price the SLA", dueDate: "2026-12-20T00:00:00.000Z", owner: GEORGE, done: false },
    ]);
    expect(validateInteraction({ followUps: ["x"] }, { partial: true }).ok).toBe(false);
  });
});

describe("owners", () => {
  const members = [
    { userId: GEORGE, name: "George", email: "george@example.com" },
    { userId: DANA, name: "Dana Whitfield", email: "dana@example.com" },
  ];

  it("links old owner text by exact name or email, ignoring case", () => {
    expect(matchLegacyOwner(" george ", members)).toBe(GEORGE);
    expect(matchLegacyOwner("DANA@example.com", members)).toBe(DANA);
  });

  it("leaves a near miss or a tie unassigned rather than guessing", () => {
    expect(matchLegacyOwner("Dana", members)).toBeUndefined();
    expect(matchLegacyOwner("Josh", members)).toBeUndefined();
    const twins = [...members, { userId: "other", name: "George", email: "g2@example.com" }];
    expect(matchLegacyOwner("George", twins)).toBeUndefined();
    expect(memberOptions(twins)[0].label).toBe("George (george@example.com)");
  });

  it("names the owner, the unassigned state, and someone who has left", () => {
    const options = memberOptions(members);
    expect(ownerLabel(options, GEORGE)).toBe("George");
    expect(ownerLabel(options, undefined)).toBe("Unassigned");
    expect(ownerLabel(options, undefined, "Josh")).toBe("Unassigned (was Josh)");
    expect(ownerLabel(options, "gone")).toBe("Former member");
  });
});

describe("filterClients", () => {
  const client = (name: string, pipelineStage: string, owner?: string) => ({
    name,
    pipelineStage,
    owner,
    status: "prospect",
    tags: [],
  });
  const book = [
    client("A", "gathered", GEORGE),
    client("B", "gathered", DANA),
    client("C", "scoped", GEORGE),
    client("D", "gathered"),
    client("E", "resting", GEORGE),
  ];
  const names = (filter: Parameters<typeof filterClients>[1]) =>
    filterClients(book, filter).map((entry) => entry.name);

  it("returns exactly the clients in a stage, with an owner, or both", () => {
    expect(names({ stage: "gathered" })).toEqual(["A", "B", "D"]);
    expect(names({ owner: GEORGE })).toEqual(["A", "C", "E"]);
    expect(names({ owner: GEORGE, stage: "gathered" })).toEqual(["A"]);
    expect(names({ owner: UNASSIGNED })).toEqual(["D"]);
    expect(names({ owner: DANA, stage: "scoped" })).toEqual([]);
    expect(names({})).toHaveLength(5);
  });
});

describe("money", () => {
  it("totals expected value across open stages only", () => {
    const clients = [
      { pipelineStage: "gathered", expectedValue: 1000 },
      { pipelineStage: "scoped", expectedValue: 500 },
      { pipelineStage: "replied" },
      { pipelineStage: "started", expectedValue: 9999 },
      { pipelineStage: "resting", expectedValue: 9999 },
    ];
    expect(openPipelineTotal(clients, DEFAULT_PIPELINE)).toBe(1500);
    expect(openPipelineTotal(clients, { ...DEFAULT_PIPELINE, openStages: ["started"] })).toBe(9999);
  });

  it("shows a total by the same rule as a single value: blank is a dash, zero is $0", () => {
    expect(formatCurrency(sumMoney([undefined, undefined]))).toBe("—");
    expect(formatCurrency(sumMoney([undefined, 0]))).toBe("$0");
    expect(sumMoney([undefined, 5, 7])).toBe(12);
  });
});

describe("nudges", () => {
  const lead = (lastInteractionAt: string | undefined, pipelineStage = "gathered") => ({
    pipelineStage,
    createdAt: "2026-11-01T15:00:00.000Z",
    lastInteractionAt,
  });
  const nudge = (subject: ReturnType<typeof lead>) => nudgeFor(subject, DEFAULT_PIPELINE, TODAY);

  it("flags at the first window, and as final at the second", () => {
    expect(nudge(lead("2026-12-13T15:00:00.000Z"))).toBeNull();
    expect(nudge(lead("2026-12-12T15:00:00.000Z"))).toBe("first");
    expect(nudge(lead("2026-12-06T15:00:00.000Z"))).toBe("first");
    expect(nudge(lead("2026-12-05T15:00:00.000Z"))).toBe("final");
  });

  it("only applies to gathered and replied", () => {
    const quiet = "2026-11-20T15:00:00.000Z";
    expect(nudge(lead(quiet, "replied"))).toBe("final");
    for (const stage of ["call_done", "scoped", "started", "recurring", "resting"]) {
      expect(nudge(lead(quiet, stage))).toBeNull();
    }
  });

  it("follows the configured windows", () => {
    const patient = { ...DEFAULT_PIPELINE, firstNudgeDays: 20, finalNudgeDays: 40 };
    expect(nudgeFor(lead("2026-12-05T15:00:00.000Z"), patient, TODAY)).toBeNull();
  });

  it("counts from the day a lead was added when nobody has contacted it", () => {
    expect(nudge(lead(undefined))).toBe("final");
  });
});

describe("the due queue", () => {
  const client = (id: string, pipelineStage: string, lastInteractionAt: string, owner?: string) => ({
    id,
    name: `Client ${id}`,
    pipelineStage,
    owner,
    createdAt: "2026-11-01T15:00:00.000Z",
    stats: { lastInteractionAt },
  });
  const followUp = (id: string, dueDate?: string, owner: string | undefined = GEORGE, done = false) => ({
    id,
    clientId: "1",
    text: id,
    dueDate: dueDate && `${dueDate}T00:00:00.000Z`,
    owner,
    done,
    createdAt: "2026-12-01T00:00:00.000Z",
  });
  const clients = [client("1", "scoped", "2026-12-14T15:00:00.000Z", GEORGE)];

  it("flags the one due yesterday and puts it ahead of the one due tomorrow", () => {
    const { followUps } = buildDueQueue(
      clients,
      [followUp("tomorrow", "2026-12-16"), followUp("undated"), followUp("yesterday", "2026-12-14")],
      DEFAULT_PIPELINE,
      TODAY,
    );
    expect(followUps.map((entry) => [entry.id, entry.overdue])).toEqual([
      ["yesterday", true],
      ["tomorrow", false],
      ["undated", false],
    ]);
  });

  it("does not call something due today overdue, even late in the evening", () => {
    // 9pm in New York is already the next day in UTC.
    const evening = dayKey(new Date("2026-12-16T02:00:00.000Z"), DEFAULT_PIPELINE.timeZone);
    expect(evening).toBe(TODAY);
    expect(dueLabel("2026-12-15T00:00:00.000Z", evening)).toBe("Due today");
    expect(dueLabel("2026-12-16T00:00:00.000Z", evening)).toBe("Due tomorrow");
    expect(dueLabel("2026-12-14T00:00:00.000Z", evening)).toBe("Overdue by 1 day");
  });

  it("leaves out what is done and what has no client", () => {
    const orphan = { ...followUp("orphan"), clientId: "deleted" };
    const { followUps } = buildDueQueue(
      clients,
      [followUp("done", "2026-12-14", GEORGE, true), orphan],
      DEFAULT_PIPELINE,
      TODAY,
    );
    expect(followUps).toEqual([]);
  });

  it("shows a member their own, plus quiet leads nobody owns", () => {
    const quiet = "2026-12-01T15:00:00.000Z";
    const queue = buildDueQueue(
      [
        ...clients,
        client("2", "gathered", quiet, DANA),
        client("3", "gathered", quiet),
        client("4", "replied", "2026-12-12T15:00:00.000Z", GEORGE),
      ],
      [
        followUp("mine", "2026-12-16"),
        followUp("hers", "2026-12-16", DANA),
        { ...followUp("nobody"), owner: undefined },
      ],
      DEFAULT_PIPELINE,
      TODAY,
    );
    expect(queue.followUps).toHaveLength(3);
    expect(queue.nudges.map((entry) => [entry.clientId, entry.nudge])).toEqual([
      ["2", "final"],
      ["3", "final"],
      ["4", "first"],
    ]);
    const mine = queueForMember(queue, GEORGE);
    expect(mine.followUps.map((entry) => entry.id)).toEqual(["mine"]);
    expect(mine.nudges.map((entry) => entry.clientId)).toEqual(["3", "4"]);
  });

  it("carries a client's nudge flag onto its follow-ups", () => {
    const { followUps } = buildDueQueue(
      [client("1", "gathered", "2026-12-12T15:00:00.000Z")],
      [followUp("a", "2026-12-16")],
      DEFAULT_PIPELINE,
      TODAY,
    );
    expect(followUps[0].nudge).toBe("first");
  });
});
