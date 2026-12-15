/**
 * The sales pipeline: stages, open pipeline value, nudge windows, and the due
 * queue's date rules.
 *
 * Separate from `Client.status`, which is account HEALTH. A client can be a
 * healthy "active" account and sit in any stage; the two never imply each
 * other after the one-time migration seeds a starting stage.
 *
 * Pure and free of server imports on purpose: the pages, the API, and the
 * client components all read the same rules from here, so a "Nudge due" flag
 * cannot mean one thing in the list and another in the queue. Every list and
 * number is config (`readPipelineConfig`), never a constant in the logic.
 */

export interface PipelineStage {
  key: string;
  label: string;
}

export interface PipelineConfig {
  /** In pipeline order; the order is what the UI shows. */
  stages: PipelineStage[];
  /** Where a new client starts. */
  defaultStage: string;
  /** Stages whose expected value counts as open pipeline. */
  openStages: string[];
  /** Stages where silence earns a nudge flag. */
  nudgeStages: string[];
  /** Where the one-click move sends a lead that has gone quiet. */
  restingStage: string;
  firstNudgeDays: number;
  finalNudgeDays: number;
  /**
   * The zone "today" is measured in. Without one, the server's UTC day flips
   * mid-evening in New York and everything due today reads as overdue.
   */
  timeZone: string;
}

export const DEFAULT_PIPELINE: PipelineConfig = {
  stages: [
    { key: "gathered", label: "Gathered" },
    { key: "replied", label: "Replied" },
    { key: "call_done", label: "Call done" },
    { key: "scoped", label: "Scoped" },
    { key: "started", label: "Started" },
    { key: "recurring", label: "Recurring" },
    { key: "resting", label: "Resting" },
  ],
  defaultStage: "gathered",
  openStages: ["gathered", "replied", "call_done", "scoped"],
  nudgeStages: ["gathered", "replied"],
  restingStage: "resting",
  firstNudgeDays: 3,
  finalNudgeDays: 10,
  timeZone: "America/New_York",
};

// ------------------------------------------------------------------ config

function readList(value: string | undefined, fallback: string[]): string[] {
  if (!value?.trim()) return fallback;
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** `key:Label` pairs, comma separated. A missing label falls back to the key. */
function readStages(value: string | undefined, fallback: PipelineStage[]): PipelineStage[] {
  if (!value?.trim()) return fallback;
  return readList(value, []).map((entry) => {
    const [key, ...label] = entry.split(":");
    return { key: key.trim(), label: label.join(":").trim() || key.trim() };
  });
}

function readDays(value: string | undefined, fallback: number): number {
  return value?.trim() ? Number(value) : fallback;
}

export function readPipelineConfig(env: Record<string, string | undefined>): PipelineConfig {
  return {
    stages: readStages(env.REDBOOK_PIPELINE_STAGES, DEFAULT_PIPELINE.stages),
    defaultStage: env.REDBOOK_PIPELINE_DEFAULT_STAGE?.trim() || DEFAULT_PIPELINE.defaultStage,
    openStages: readList(env.REDBOOK_PIPELINE_OPEN_STAGES, DEFAULT_PIPELINE.openStages),
    nudgeStages: readList(env.REDBOOK_NUDGE_STAGES, DEFAULT_PIPELINE.nudgeStages),
    restingStage: env.REDBOOK_PIPELINE_RESTING_STAGE?.trim() || DEFAULT_PIPELINE.restingStage,
    firstNudgeDays: readDays(env.REDBOOK_FIRST_NUDGE_DAYS, DEFAULT_PIPELINE.firstNudgeDays),
    finalNudgeDays: readDays(env.REDBOOK_FINAL_NUDGE_DAYS, DEFAULT_PIPELINE.finalNudgeDays),
    timeZone: env.REDBOOK_TIME_ZONE?.trim() || DEFAULT_PIPELINE.timeZone,
  };
}

/**
 * A stage list that disagrees with its own open or nudge list would silently
 * drop money from the pipeline total, so it is a config error, reported the
 * way a missing MONGODB_URI is.
 */
export function validatePipelineConfig(config: PipelineConfig): string[] {
  const errors: string[] = [];
  const keys = config.stages.map((stage) => stage.key);
  if (keys.some((key) => !/^[a-z0-9_]+$/.test(key))) {
    errors.push("REDBOOK_PIPELINE_STAGES keys must be lowercase letters, digits, or underscores");
  }
  if (new Set(keys).size !== keys.length) errors.push("REDBOOK_PIPELINE_STAGES has a duplicate key");

  const references: Array<[string, string[]]> = [
    ["REDBOOK_PIPELINE_DEFAULT_STAGE", [config.defaultStage]],
    ["REDBOOK_PIPELINE_OPEN_STAGES", config.openStages],
    ["REDBOOK_NUDGE_STAGES", config.nudgeStages],
    ["REDBOOK_PIPELINE_RESTING_STAGE", [config.restingStage]],
  ];
  for (const [name, stages] of references) {
    const unknown = stages.filter((stage) => !keys.includes(stage));
    if (unknown.length > 0) errors.push(`${name} names unknown stages: ${unknown.join(", ")}`);
  }

  if (!Number.isInteger(config.firstNudgeDays) || config.firstNudgeDays < 1) {
    errors.push("REDBOOK_FIRST_NUDGE_DAYS must be a whole number of days, 1 or more");
  }
  if (!Number.isInteger(config.finalNudgeDays) || config.finalNudgeDays <= config.firstNudgeDays) {
    errors.push("REDBOOK_FINAL_NUDGE_DAYS must be a whole number of days past the first nudge");
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: config.timeZone });
  } catch {
    errors.push("REDBOOK_TIME_ZONE is not a known time zone");
  }
  return errors;
}

/** A key no longer in config still renders, as itself, rather than vanishing. */
export function stageLabel(config: PipelineConfig, key: string): string {
  return config.stages.find((stage) => stage.key === key)?.label ?? key;
}

// ------------------------------------------------------------------- money

/**
 * Sum of the amounts people actually entered. Undefined when nobody entered
 * one, so a total follows the same rule as a single value: blank is a dash,
 * zero is $0.
 */
export function sumMoney(values: Array<number | undefined>): number | undefined {
  const known = values.filter((value): value is number => typeof value === "number");
  return known.length > 0 ? known.reduce((sum, value) => sum + value, 0) : undefined;
}

export function openPipelineTotal(
  clients: ReadonlyArray<{ pipelineStage: string; expectedValue?: number }>,
  config: PipelineConfig,
): number | undefined {
  return sumMoney(
    clients
      .filter((client) => config.openStages.includes(client.pipelineStage))
      .map((client) => client.expectedValue),
  );
}

// ----------------------------------------------------------------- filters

/** Filter value for "no owner", distinct from "any owner". */
export const UNASSIGNED = "unassigned";

export interface ClientFilter {
  query?: string;
  status?: string;
  stage?: string;
  /** A member id, or `UNASSIGNED`. */
  owner?: string;
}

/** The one definition of a filtered client list, shared by the page and the API. */
export function filterClients<
  T extends {
    name: string;
    industry?: string;
    tags: string[];
    status: string;
    pipelineStage: string;
    owner?: string;
  },
>(clients: readonly T[], filter: ClientFilter): T[] {
  const needle = filter.query?.trim().toLowerCase();
  return clients.filter((client) => {
    if (filter.status && client.status !== filter.status) return false;
    if (filter.stage && client.pipelineStage !== filter.stage) return false;
    if (filter.owner === UNASSIGNED ? client.owner : filter.owner && client.owner !== filter.owner) {
      return false;
    }
    if (!needle) return true;
    return (
      client.name.toLowerCase().includes(needle) ||
      (client.industry ?? "").toLowerCase().includes(needle) ||
      client.tags.some((tag) => tag.toLowerCase().includes(needle))
    );
  });
}

// -------------------------------------------------------------------- days

/** The calendar day an instant falls on in `timeZone`, as YYYY-MM-DD. */
export function dayKey(instant: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instant));
}

/** Whole calendar days from one YYYY-MM-DD to another. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/**
 * Days until a due date; negative once it has passed. A due date is a
 * calendar day stored as UTC midnight, so its day is read in UTC while
 * `today` is the reader's day.
 */
function daysUntilDue(dueDate: string, today: string): number {
  return daysBetween(today, dueDate.slice(0, 10));
}

export function isOverdue(dueDate: string | undefined, today: string): boolean {
  return dueDate !== undefined && daysUntilDue(dueDate, today) < 0;
}

export function dueLabel(dueDate: string | undefined, today: string): string {
  if (!dueDate) return "No due date";
  const days = daysUntilDue(dueDate, today);
  if (days < 0) return `Overdue by ${-days} day${days === -1 ? "" : "s"}`;
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return `Due in ${days} days`;
}

// ------------------------------------------------------------------ nudges

export type Nudge = "first" | "final";

export const NUDGE_LABELS: Record<Nudge, string> = {
  first: "Nudge due",
  final: "Final nudge due",
};

export interface NudgeSubject {
  pipelineStage: string;
  createdAt: string;
  /** The client's most recent interaction, if it has one. */
  lastInteractionAt?: string;
}

/**
 * Days since anyone touched this lead. Last touch is the most recent
 * interaction; a lead nobody has contacted yet counts from the day it was
 * added, otherwise the most neglected leads would be the only ones unflagged.
 */
export function daysSinceTouch(subject: NudgeSubject, config: PipelineConfig, today: string): number {
  return daysBetween(dayKey(subject.lastInteractionAt ?? subject.createdAt, config.timeZone), today);
}

/**
 * Visibility only: this decides what the book shows, and nothing in redBook
 * sends a message because of it.
 */
export function nudgeFor(subject: NudgeSubject, config: PipelineConfig, today: string): Nudge | null {
  if (!config.nudgeStages.includes(subject.pipelineStage)) return null;
  const days = daysSinceTouch(subject, config, today);
  if (days >= config.finalNudgeDays) return "final";
  if (days >= config.firstNudgeDays) return "first";
  return null;
}

// --------------------------------------------------------------- due queue

/** Dated first, soonest first; undated last, oldest first. */
export function compareDue(
  a: { dueDate?: string; createdAt: string },
  b: { dueDate?: string; createdAt: string },
): number {
  if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
  if (Boolean(a.dueDate) !== Boolean(b.dueDate)) return a.dueDate ? -1 : 1;
  return a.createdAt.localeCompare(b.createdAt);
}

export interface DueFollowUp {
  id: string;
  clientId: string;
  clientName: string;
  text: string;
  dueDate?: string;
  owner?: string;
  overdue: boolean;
  nudge: Nudge | null;
}

export interface DueNudge {
  clientId: string;
  clientName: string;
  stage: string;
  owner?: string;
  days: number;
  nudge: Nudge;
}

export interface DueQueue {
  followUps: DueFollowUp[];
  nudges: DueNudge[];
}

/** Everything the org owes people: open follow-ups, and leads gone quiet. */
export function buildDueQueue(
  clients: ReadonlyArray<
    { id: string; name: string; owner?: string; stats: { lastInteractionAt?: string } } & Omit<
      NudgeSubject,
      "lastInteractionAt"
    >
  >,
  followUps: ReadonlyArray<{
    id: string;
    clientId: string;
    text: string;
    dueDate?: string;
    owner?: string;
    done: boolean;
    createdAt: string;
  }>,
  config: PipelineConfig,
  today: string,
): DueQueue {
  const nudges: DueNudge[] = [];
  const byId = new Map<string, { name: string; nudge: Nudge | null }>();
  for (const client of clients) {
    const subject = { ...client, lastInteractionAt: client.stats.lastInteractionAt };
    const nudge = nudgeFor(subject, config, today);
    byId.set(client.id, { name: client.name, nudge });
    if (nudge) {
      nudges.push({
        clientId: client.id,
        clientName: client.name,
        stage: client.pipelineStage,
        owner: client.owner,
        days: daysSinceTouch(subject, config, today),
        nudge,
      });
    }
  }
  nudges.sort((a, b) => b.days - a.days || a.clientName.localeCompare(b.clientName));

  const open: DueFollowUp[] = [];
  for (const followUp of [...followUps].sort(compareDue)) {
    const client = byId.get(followUp.clientId);
    if (followUp.done || !client) continue;
    open.push({
      id: followUp.id,
      clientId: followUp.clientId,
      clientName: client.name,
      text: followUp.text,
      dueDate: followUp.dueDate,
      owner: followUp.owner,
      overdue: isOverdue(followUp.dueDate, today),
      nudge: client.nudge,
    });
  }
  return { followUps: open, nudges };
}

/**
 * One member's share of the queue. Follow-ups are theirs only when assigned
 * to them. A quiet lead with no owner stays in everyone's view, because
 * otherwise an unassigned lead would go quiet with nobody being told.
 */
export function queueForMember(queue: DueQueue, memberId: string): DueQueue {
  return {
    followUps: queue.followUps.filter((followUp) => followUp.owner === memberId),
    nudges: queue.nudges.filter((nudge) => !nudge.owner || nudge.owner === memberId),
  };
}
