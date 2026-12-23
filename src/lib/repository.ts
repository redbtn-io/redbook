import "server-only";

import { ObjectId, type Collection, type Document, type Filter } from "mongodb";

import { getConfig } from "@/lib/config";
import { connectMongo } from "@/lib/mongo";
import { stageForStatus } from "@/lib/migration-plan";
import { compareDue, stageLabel } from "@/lib/pipeline";
import { bookStamp, requireBookFilter, type OrgMembership } from "@/lib/authz";
import type { Principal } from "@/lib/session";
import type {
  BaseRecord,
  Client,
  ClientInput,
  Contact,
  ContactInput,
  FollowUp,
  FollowUpInput,
  Interaction,
  InteractionInput,
  Note,
  NoteInput,
} from "@/lib/crm";

/**
 * Persistence for the CRM.
 *
 * Every function takes a proven `OrgMembership` rather than a bare `orgId`.
 * That is deliberate: an `OrgMembership` can only be produced by
 * `resolveBooks()` from a verified principal, so it is impossible to
 * call a repository function against a tenant the caller has not been proven
 * to belong to. The org filter is merged into every query and every write.
 *
 * Writes additionally take the `Principal` so `createdBy` records WHO acted,
 * separately from WHICH tenant owns the row.
 */

export function isValidObjectId(value: string): boolean {
  return ObjectId.isValid(value) && String(new ObjectId(value)) === value;
}

async function collection<T extends Document>(name: string): Promise<Collection<T>> {
  const db = await connectMongo();
  return db.collection<T>(name);
}

function nowIso(): string {
  return new Date().toISOString();
}

interface StoredBase {
  _id: ObjectId;
  orgId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

function toBase(doc: StoredBase) {
  return {
    id: String(doc._id),
    orgId: doc.orgId,
    createdBy: doc.createdBy,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** Scope a filter to the proven book. Callers cannot bypass this. */
function scoped<T extends Document>(membership: OrgMembership, extra: Filter<T> = {}): Filter<T> {
  return { ...requireBookFilter(membership), ...extra } as Filter<T>;
}

/**
 * A validated patch as a Mongo update. A key present but undefined means
 * "clear this field", and is removed rather than stored: the driver would
 * write it as null, and a null ARR is a third kind of blank.
 */
function toUpdate(patch: object): Document {
  const entries = Object.entries(patch);
  const cleared = entries.filter(([, value]) => value === undefined);
  return {
    $set: {
      ...Object.fromEntries(entries.filter(([, value]) => value !== undefined)),
      updatedAt: nowIso(),
    },
    ...(cleared.length > 0 ? { $unset: Object.fromEntries(cleared.map(([key]) => [key, ""])) } : {}),
  };
}

/** The same rule for inserts: an absent value is an absent key. */
function withoutUndefined<T extends object>(doc: T): T {
  return Object.fromEntries(Object.entries(doc).filter(([, value]) => value !== undefined)) as T;
}

// ---------------------------------------------------------------- clients

/** Optional fields read back as null on rows written before `withoutUndefined`. */
type StoredClient = StoredBase & Omit<Client, keyof BaseRecord>;

function toClient(doc: StoredClient): Client {
  // No stage means the migration has not reached this row yet, so `owner`
  // still holds the old free text and must not be read as a member id.
  const migrated = Boolean(doc.pipelineStage);
  return {
    ...toBase(doc),
    name: doc.name,
    industry: doc.industry ?? undefined,
    website: doc.website ?? undefined,
    status: doc.status,
    pipelineStage: doc.pipelineStage ?? stageForStatus(doc.status),
    expectedValue: doc.expectedValue ?? undefined,
    expectedCloseDate: doc.expectedCloseDate ?? undefined,
    owner: (migrated && doc.owner) || undefined,
    legacyOwner: (migrated ? doc.legacyOwner : doc.owner) ?? undefined,
    arr: doc.arr ?? undefined,
    renewalDate: doc.renewalDate ?? undefined,
    tags: doc.tags ?? [],
    summary: doc.summary ?? undefined,
  };
}

export async function listClients(membership: OrgMembership): Promise<Client[]> {
  const clients = await collection<StoredClient>("clients");
  const docs = await clients.find(scoped(membership)).sort({ name: 1 }).limit(5000).toArray();
  return docs.map(toClient);
}

export async function getClient(membership: OrgMembership, clientId: string): Promise<Client | null> {
  if (!isValidObjectId(clientId)) return null;
  const clients = await collection<StoredClient>("clients");
  const doc = await clients.findOne(scoped(membership, { _id: new ObjectId(clientId) }));
  return doc ? toClient(doc) : null;
}

export async function createClient(
  membership: OrgMembership,
  principal: Principal,
  input: ClientInput,
): Promise<Client> {
  const clients = await collection<StoredClient>("clients");
  const timestamp = nowIso();
  const doc = withoutUndefined({
    ...bookStamp(membership),
    createdBy: principal.userId,
    createdAt: timestamp,
    updatedAt: timestamp,
    name: input.name,
    industry: input.industry,
    website: input.website,
    status: input.status,
    pipelineStage: input.pipelineStage ?? getConfig().pipeline.defaultStage,
    expectedValue: input.expectedValue,
    expectedCloseDate: input.expectedCloseDate,
    owner: input.owner,
    arr: input.arr,
    renewalDate: input.renewalDate,
    tags: input.tags ?? [],
    summary: input.summary,
  }) as Omit<StoredClient, "_id">;
  const result = await clients.insertOne(doc as StoredClient);
  return toClient({ ...(doc as StoredClient), _id: result.insertedId });
}

/**
 * Every stage change goes through here, whichever screen or caller made it,
 * so every one of them leaves an interaction. That interaction is the lead's
 * last touch, which is what the nudge windows count from.
 *
 * The update returns the row as it was BEFORE the write, so the move is
 * judged against what it actually replaced: two people moving a lead to the
 * same stage at once record one move, not two.
 */
export async function updateClient(
  membership: OrgMembership,
  principal: Principal,
  clientId: string,
  patch: Partial<ClientInput>,
): Promise<Client | null> {
  if (!isValidObjectId(clientId)) return null;
  const clients = await collection<StoredClient>("clients");
  const filter = scoped<StoredClient>(membership, { _id: new ObjectId(clientId) });
  const before = await clients.findOneAndUpdate(filter, toUpdate(patch), { returnDocument: "before" });
  if (!before) return null;

  const from = toClient(before).pipelineStage;
  if (patch.pipelineStage && patch.pipelineStage !== from) {
    try {
      await createInteraction(membership, principal, clientId, {
        type: "other",
        subject: `Stage moved to ${stageLabel(getConfig().pipeline, patch.pipelineStage)}.`,
        occurredAt: nowIso(),
        participants: [],
        followUps: [],
      });
    } catch (error) {
      // A move with no record would leave the nudge clock running on the old
      // touch, so a move that cannot be recorded does not happen.
      await clients.updateOne(
        { ...filter, pipelineStage: patch.pipelineStage } as Filter<StoredClient>,
        { $set: { pipelineStage: from } } as Document,
      );
      throw error;
    }
  }
  return getClient(membership, clientId);
}

/**
 * Deleting a client removes its whole record set. Doing this in one place
 * (rather than leaving its child records behind) keeps the org from
 * accumulating orphans that would still match an org-scoped query.
 */
export async function deleteClient(membership: OrgMembership, clientId: string): Promise<boolean> {
  if (!isValidObjectId(clientId)) return false;
  const clients = await collection<StoredClient>("clients");
  const result = await clients.deleteOne(scoped(membership, { _id: new ObjectId(clientId) }));
  if (result.deletedCount === 0) return false;
  for (const name of ["contacts", "notes", "interactions", "follow_ups"] as const) {
    const child = await collection(name);
    await child.deleteMany(scoped(membership, { clientId }) as Filter<Document>);
  }
  return true;
}

// --------------------------------------------------------------- contacts

type StoredContact = StoredBase & Omit<Contact, keyof BaseRecord>;

function toContact(doc: StoredContact): Contact {
  return {
    ...toBase(doc),
    clientId: doc.clientId,
    name: doc.name,
    title: doc.title,
    email: doc.email,
    phone: doc.phone,
    isPrimary: Boolean(doc.isPrimary),
    notes: doc.notes,
  };
}

export async function listContacts(membership: OrgMembership, clientId: string): Promise<Contact[]> {
  const contacts = await collection<StoredContact>("contacts");
  const docs = await contacts
    .find(scoped(membership, { clientId }))
    .sort({ isPrimary: -1, name: 1 })
    .limit(500)
    .toArray();
  return docs.map(toContact);
}

export async function createContact(
  membership: OrgMembership,
  principal: Principal,
  clientId: string,
  input: ContactInput,
): Promise<Contact> {
  const contacts = await collection<StoredContact>("contacts");
  const timestamp = nowIso();
  const doc = {
    ...bookStamp(membership),
    createdBy: principal.userId,
    createdAt: timestamp,
    updatedAt: timestamp,
    clientId,
    name: input.name,
    title: input.title,
    email: input.email,
    phone: input.phone,
    isPrimary: Boolean(input.isPrimary),
    notes: input.notes,
  } as Omit<StoredContact, "_id">;
  const result = await contacts.insertOne(doc as StoredContact);
  return toContact({ ...(doc as StoredContact), _id: result.insertedId });
}

export async function updateContact(
  membership: OrgMembership,
  contactId: string,
  patch: Partial<ContactInput>,
): Promise<Contact | null> {
  if (!isValidObjectId(contactId)) return null;
  const contacts = await collection<StoredContact>("contacts");
  const doc = await contacts.findOneAndUpdate(
    scoped(membership, { _id: new ObjectId(contactId) }),
    { $set: { ...patch, updatedAt: nowIso() } },
    { returnDocument: "after" },
  );
  return doc ? toContact(doc) : null;
}

export async function deleteContact(membership: OrgMembership, contactId: string): Promise<boolean> {
  if (!isValidObjectId(contactId)) return false;
  const contacts = await collection<StoredContact>("contacts");
  const result = await contacts.deleteOne(scoped(membership, { _id: new ObjectId(contactId) }));
  return result.deletedCount > 0;
}

// ------------------------------------------------------------------ notes

type StoredNote = StoredBase & Omit<Note, keyof BaseRecord>;

function toNote(doc: StoredNote): Note {
  return {
    ...toBase(doc),
    clientId: doc.clientId,
    body: doc.body,
    pinned: Boolean(doc.pinned),
  };
}

export async function listNotes(membership: OrgMembership, clientId: string): Promise<Note[]> {
  const notes = await collection<StoredNote>("notes");
  const docs = await notes
    .find(scoped(membership, { clientId }))
    .sort({ pinned: -1, createdAt: -1 })
    .limit(500)
    .toArray();
  return docs.map(toNote);
}

export async function createNote(
  membership: OrgMembership,
  principal: Principal,
  clientId: string,
  input: NoteInput,
): Promise<Note> {
  const notes = await collection<StoredNote>("notes");
  const timestamp = nowIso();
  const doc = {
    ...bookStamp(membership),
    createdBy: principal.userId,
    createdAt: timestamp,
    updatedAt: timestamp,
    clientId,
    body: input.body,
    pinned: Boolean(input.pinned),
  } as Omit<StoredNote, "_id">;
  const result = await notes.insertOne(doc as StoredNote);
  return toNote({ ...(doc as StoredNote), _id: result.insertedId });
}

export async function updateNote(
  membership: OrgMembership,
  noteId: string,
  patch: Partial<NoteInput>,
): Promise<Note | null> {
  if (!isValidObjectId(noteId)) return null;
  const notes = await collection<StoredNote>("notes");
  const doc = await notes.findOneAndUpdate(
    scoped(membership, { _id: new ObjectId(noteId) }),
    { $set: { ...patch, updatedAt: nowIso() } },
    { returnDocument: "after" },
  );
  return doc ? toNote(doc) : null;
}

export async function deleteNote(membership: OrgMembership, noteId: string): Promise<boolean> {
  if (!isValidObjectId(noteId)) return false;
  const notes = await collection<StoredNote>("notes");
  const result = await notes.deleteOne(scoped(membership, { _id: new ObjectId(noteId) }));
  return result.deletedCount > 0;
}

// ----------------------------------------------------------- interactions

type StoredInteraction = StoredBase & Omit<Interaction, keyof BaseRecord | "followUps">;

function toInteraction(doc: StoredInteraction, followUps: FollowUp[]): Interaction {
  return {
    ...toBase(doc),
    clientId: doc.clientId,
    type: doc.type,
    subject: doc.subject,
    occurredAt: doc.occurredAt,
    participants: doc.participants ?? [],
    summary: doc.summary,
    transcript: doc.transcript,
    followUps,
  };
}

export async function listInteractions(
  membership: OrgMembership,
  clientId: string,
): Promise<Interaction[]> {
  const interactions = await collection<StoredInteraction>("interactions");
  const [docs, followUps] = await Promise.all([
    interactions.find(scoped(membership, { clientId })).sort({ occurredAt: -1 }).limit(500).toArray(),
    listFollowUps(membership, clientId),
  ]);
  return docs.map((doc) =>
    toInteraction(
      doc,
      followUps.filter((followUp) => followUp.interactionId === String(doc._id)),
    ),
  );
}

export async function createInteraction(
  membership: OrgMembership,
  principal: Principal,
  clientId: string,
  input: InteractionInput,
): Promise<Interaction> {
  const interactions = await collection<StoredInteraction>("interactions");
  const timestamp = nowIso();
  const doc = {
    ...bookStamp(membership),
    createdBy: principal.userId,
    createdAt: timestamp,
    updatedAt: timestamp,
    clientId,
    type: input.type,
    subject: input.subject,
    occurredAt: input.occurredAt,
    participants: input.participants ?? [],
    summary: input.summary,
    transcript: input.transcript,
  } as Omit<StoredInteraction, "_id">;
  const result = await interactions.insertOne(doc as StoredInteraction);
  const followUps: FollowUp[] = [];
  for (const entry of input.followUps ?? []) {
    const followUp = typeof entry === "string" ? { text: entry, done: false } : entry;
    followUps.push(
      await createFollowUp(membership, principal, clientId, followUp, String(result.insertedId)),
    );
  }
  return toInteraction({ ...(doc as StoredInteraction), _id: result.insertedId }, followUps);
}

export async function updateInteraction(
  membership: OrgMembership,
  interactionId: string,
  patch: Omit<Partial<InteractionInput>, "followUps">,
): Promise<Interaction | null> {
  if (!isValidObjectId(interactionId)) return null;
  const interactions = await collection<StoredInteraction>("interactions");
  const doc = await interactions.findOneAndUpdate(
    scoped(membership, { _id: new ObjectId(interactionId) }),
    { $set: { ...patch, updatedAt: nowIso() } },
    { returnDocument: "after" },
  );
  if (!doc) return null;
  const followUps = await listFollowUps(membership, doc.clientId);
  return toInteraction(
    doc,
    followUps.filter((followUp) => followUp.interactionId === interactionId),
  );
}

/** An interaction's follow-ups go with it, as they did when they were a field on it. */
export async function deleteInteraction(
  membership: OrgMembership,
  interactionId: string,
): Promise<boolean> {
  if (!isValidObjectId(interactionId)) return false;
  const interactions = await collection<StoredInteraction>("interactions");
  const result = await interactions.deleteOne(scoped(membership, { _id: new ObjectId(interactionId) }));
  if (result.deletedCount === 0) return false;
  const followUps = await collection<StoredFollowUp>("follow_ups");
  await followUps.deleteMany(scoped(membership, { interactionId }));
  return true;
}

// ------------------------------------------------------------- follow-ups

type StoredFollowUp = StoredBase & Omit<FollowUp, keyof BaseRecord>;

function toFollowUp(doc: StoredFollowUp): FollowUp {
  return {
    ...toBase(doc),
    clientId: doc.clientId,
    interactionId: doc.interactionId,
    text: doc.text,
    dueDate: doc.dueDate,
    owner: doc.owner,
    done: Boolean(doc.done),
    completedAt: doc.completedAt,
  };
}

/** One client's follow-ups, done ones included, in due order. */
export async function listFollowUps(membership: OrgMembership, clientId: string): Promise<FollowUp[]> {
  const followUps = await collection<StoredFollowUp>("follow_ups");
  const docs = await followUps.find(scoped(membership, { clientId })).toArray();
  return docs.map(toFollowUp).sort(compareDue);
}

/**
 * Every open follow-up in the org. Deliberately uncapped: a limit here would
 * drop promises from the due queue without saying so.
 */
export async function listOpenFollowUps(membership: OrgMembership): Promise<FollowUp[]> {
  const followUps = await collection<StoredFollowUp>("follow_ups");
  const docs = await followUps.find(scoped(membership, { done: false })).toArray();
  return docs.map(toFollowUp).sort(compareDue);
}

export async function getFollowUp(
  membership: OrgMembership,
  followUpId: string,
): Promise<FollowUp | null> {
  if (!isValidObjectId(followUpId)) return null;
  const followUps = await collection<StoredFollowUp>("follow_ups");
  const doc = await followUps.findOne(scoped(membership, { _id: new ObjectId(followUpId) }));
  return doc ? toFollowUp(doc) : null;
}

export async function createFollowUp(
  membership: OrgMembership,
  principal: Principal,
  clientId: string,
  input: FollowUpInput,
  interactionId?: string,
): Promise<FollowUp> {
  const followUps = await collection<StoredFollowUp>("follow_ups");
  const timestamp = nowIso();
  const doc = withoutUndefined({
    ...bookStamp(membership),
    createdBy: principal.userId,
    createdAt: timestamp,
    updatedAt: timestamp,
    clientId,
    interactionId,
    text: input.text,
    dueDate: input.dueDate,
    owner: input.owner,
    done: input.done,
    completedAt: input.done ? timestamp : undefined,
  }) as Omit<StoredFollowUp, "_id">;
  const result = await followUps.insertOne(doc as StoredFollowUp);
  return toFollowUp({ ...(doc as StoredFollowUp), _id: result.insertedId });
}

export async function updateFollowUp(
  membership: OrgMembership,
  followUpId: string,
  patch: Partial<FollowUpInput>,
): Promise<FollowUp | null> {
  const current = await getFollowUp(membership, followUpId);
  if (!current) return null;
  // `completedAt` is when it was first marked done, so saying "done" twice
  // does not move it, and reopening clears it.
  const completion =
    patch.done === undefined || patch.done === current.done
      ? {}
      : { completedAt: patch.done ? nowIso() : undefined };
  const followUps = await collection<StoredFollowUp>("follow_ups");
  const doc = await followUps.findOneAndUpdate(
    scoped(membership, { _id: new ObjectId(followUpId) }),
    toUpdate({ ...patch, ...completion }),
    { returnDocument: "after" },
  );
  return doc ? toFollowUp(doc) : null;
}

export async function deleteFollowUp(membership: OrgMembership, followUpId: string): Promise<boolean> {
  if (!isValidObjectId(followUpId)) return false;
  const followUps = await collection<StoredFollowUp>("follow_ups");
  const result = await followUps.deleteOne(scoped(membership, { _id: new ObjectId(followUpId) }));
  return result.deletedCount > 0;
}

// ------------------------------------------------------------------ stats

export interface ClientSummary {
  clientId: string;
  contactCount: number;
  noteCount: number;
  interactionCount: number;
  lastInteractionAt?: string;
}

/**
 * Roll-ups for the client list, computed in one aggregation per collection
 * rather than N queries per client.
 */
export async function summarizeClients(membership: OrgMembership): Promise<Map<string, ClientSummary>> {
  const [contacts, notes, interactions] = await Promise.all([
    collection("contacts"),
    collection("notes"),
    collection("interactions"),
  ]);
  const filter = scoped(membership) as Filter<Document>;

  const [contactCounts, noteCounts, interactionStats] = await Promise.all([
    contacts.aggregate([{ $match: filter }, { $group: { _id: "$clientId", n: { $sum: 1 } } }]).toArray(),
    notes.aggregate([{ $match: filter }, { $group: { _id: "$clientId", n: { $sum: 1 } } }]).toArray(),
    interactions
      .aggregate([
        { $match: filter },
        { $group: { _id: "$clientId", n: { $sum: 1 }, last: { $max: "$occurredAt" } } },
      ])
      .toArray(),
  ]);

  const summaries = new Map<string, ClientSummary>();
  const ensure = (clientId: string): ClientSummary => {
    let entry = summaries.get(clientId);
    if (!entry) {
      entry = { clientId, contactCount: 0, noteCount: 0, interactionCount: 0 };
      summaries.set(clientId, entry);
    }
    return entry;
  };

  for (const row of contactCounts) ensure(String(row._id)).contactCount = row.n as number;
  for (const row of noteCounts) ensure(String(row._id)).noteCount = row.n as number;
  for (const row of interactionStats) {
    const entry = ensure(String(row._id));
    entry.interactionCount = row.n as number;
    entry.lastInteractionAt = (row.last as string) || undefined;
  }
  return summaries;
}

export async function countClients(membership: OrgMembership): Promise<number> {
  const clients = await collection("clients");
  return clients.countDocuments(scoped(membership) as Filter<Document>);
}

// ------------------------------------------------------------ seed state

interface StoredSeedState extends Document {
  orgId: string;
  seededAt: string;
  seededBy: string;
}

/**
 * Atomically claim the one-time seed for an org. Returns true only for the
 * caller that inserted the marker; every later caller (including after all
 * clients have been deleted) gets false. The marker lives in its own
 * `seed_state` collection, separate from `clients`, so deleting every client
 * can never clear it. The unique orgId index (see mongo.ts ensureIndexes)
 * plus the upsert make the claim safe under concurrent first loads.
 */
export async function tryClaimSeed(
  membership: OrgMembership,
  principal: Principal,
): Promise<boolean> {
  const state = await collection<StoredSeedState>("seed_state");
  const prior = await state.findOneAndUpdate(
    { orgId: membership.orgId },
    {
      $setOnInsert: {
        orgId: membership.orgId,
        seededAt: nowIso(),
        seededBy: principal.userId,
      },
    },
    { upsert: true, returnDocument: "before" },
  );
  return prior === null;
}

/** Record the seed marker without claiming: used to backfill orgs that already have clients. */
export async function markSeeded(
  membership: OrgMembership,
  principal: Principal,
): Promise<void> {
  const state = await collection<StoredSeedState>("seed_state");
  await state.updateOne(
    { orgId: membership.orgId },
    {
      $setOnInsert: {
        orgId: membership.orgId,
        seededAt: nowIso(),
        seededBy: principal.userId,
      },
    },
    { upsert: true },
  );
}

/** Release a seed claim after a failed seed attempt, so a later load can retry. */
export async function releaseSeedClaim(membership: OrgMembership): Promise<void> {
  const state = await collection<StoredSeedState>("seed_state");
  await state.deleteOne({ orgId: membership.orgId });
}
