import "server-only";

import { Types } from "mongoose";
import {
  createRedOrg,
  itemPrincipalForUser,
  REDBOOK_ROLE_BINDINGS,
  type ItemVisibility,
  type RedOrgInstance,
} from "@redbtn/redorg";

import { getConfig } from "@/lib/config";
import { connectMongo } from "@/lib/mongo";
import { resolvePeopleByUserId, resolveUserIdsByEmail } from "@/lib/directory";
import { logInfo, logWarn } from "@/lib/logging";
import type { OrgMembership } from "@/lib/authz";
import type { Principal } from "@/lib/session";

/**
 * redBook's organization layer, powered by `@redbtn/redorg`.
 *
 * An org owns books. redOrg's item register says which books exist, whether a
 * book is open to its whole org or private, and who has been given access.
 * That answer is the access boundary for the whole app; `createdBy` on a
 * record is authorship for audit, not permission.
 *
 * redOrg is consumed as a LIBRARY (it is a mongoose package, not a service),
 * pointed at the SHARED ecosystem directory, the `redorg` database that
 * redSocial reads and redOffice fronts (Epic 1, November 2026). An org here
 * is the same org in every other app: same id, same members, same roles.
 * redBook's CRM records (clients, contacts, notes, interactions) still live
 * in redBook's own `redbook` database, keyed by the directory org id, which
 * did not change when the silo orgs were bridged into the directory, so no
 * record was remapped or orphaned by the move.
 *
 * The pre-integration silo (the `org_` collections inside the `redbook`
 * database) is frozen history: still on disk as the migration snapshot,
 * never read or written by this code anymore.
 *
 * Lazy singleton: `createRedOrg()` only resolves config and does not touch
 * Mongo until an operation awaits a connection, so `next build` with no
 * runtime env still compiles.
 */
let instance: RedOrgInstance | null = null;

export function getRedOrg(): RedOrgInstance {
  if (!instance) {
    const config = getConfig();
    instance = createRedOrg({
      // Production validation requires REDORG_MONGODB_URI; the fallback to
      // redBook's own database exists only so a local dev checkout without
      // the directory configured behaves the way the pre-integration app
      // did, against a throwaway local Mongo.
      mongoUri: config.redorgMongoUri || config.mongoUri,
      appName: "redbook",
      audit: {
        // Member changes are recorded through explicit `audit()` calls (see
        // recordOrgAudit below). Retention is forever, matching redSocial's
        // setting, so no TTL is baked into the shared directory's models.
        enabled: true,
        auto: false,
        retentionDays: null,
      },
      defaultOrgSettings: {
        // No team/group UI ships here, so this has no observable effect today.
        // Setting it now means a later team feature inherits org permissions
        // by default rather than silently not cascading.
        cascadeOrgPermissions: true,
      },
    });
  }
  return instance;
}

/** Test seam. */
export function resetRedOrg(): void {
  instance = null;
}

interface OrgDoc {
  _id: unknown;
  name?: string;
  slug?: string;
  ownerId?: unknown;
  status?: string;
}

function toMembership(
  org: OrgDoc,
  userId: string,
  book: { itemId: string; name: string },
  permissions: string[],
): OrgMembership {
  return {
    bookId: book.itemId,
    bookName: book.name,
    permissions,
    orgId: String(org._id),
    orgName: org.name || "Untitled org",
    orgSlug: org.slug || "",
    isOwner: String(org.ownerId ?? "") === userId,
  };
}

/** How redOrg's item register names a book. */
export function bookRef(bookId: string) {
  return { app: "book", type: "book", itemId: bookId };
}

/**
 * Every book this principal may open, with what they may do in each.
 *
 * This is the ONLY source of authority in the app. A route never trusts a
 * book or org id from the request until it has been matched against this list.
 *
 * Only active orgs count. A pending org is an unfinished signup in some other
 * app, and a suspended one is closed on purpose.
 */
export async function resolveBooks(principal: Principal): Promise<OrgMembership[]> {
  const redOrg = getRedOrg();
  const [orgs, books] = await Promise.all([
    redOrg.getUserOrgs(principal.userId) as unknown as Promise<OrgDoc[]>,
    redOrg.listItemsForUser(principal.userId, { app: "book", type: "book" }),
  ]);
  const active = new Map(
    orgs.filter((org) => !org.status || org.status === "active").map((org) => [String(org._id), org]),
  );
  return books.flatMap(({ item, permissions }) => {
    const org = active.get(String(item.organizationId));
    return org ? [toMembership(org, principal.userId, item, permissions)] : [];
  });
}

// ------------------------------------------------- redBook-managed books

interface BookOrgDoc {
  orgId: string;
  source: string;
  createdAt: string;
  /** Set once the book is in redOrg and the people who could open it still can. */
  registeredAt?: string;
}

/**
 * The registry of orgs redBook manages as books, kept in redBook's OWN
 * database (collection `book_orgs`). The directory holds every org in the
 * estate, including orgs created by other apps for other purposes. redBook
 * only seeds starter clients into books it created or that were bridged in
 * the Epic 1 migration. Seeding demo clients into another app's org would be
 * vandalism, not integration.
 */
async function bookOrgsCollection() {
  const db = await connectMongo();
  return db.collection<BookOrgDoc>("book_orgs");
}

export async function listBookOrgIds(): Promise<Set<string>> {
  try {
    const collection = await bookOrgsCollection();
    const docs = await collection.find({}).toArray();
    return new Set(docs.map((doc) => doc.orgId));
  } catch (error) {
    logWarn("Could not read the book org registry", {
      error: error instanceof Error ? error.message : "unknown error",
    });
    return new Set();
  }
}

export async function isBookOrg(orgId: string): Promise<boolean> {
  const ids = await listBookOrgIds();
  return ids.has(orgId);
}

export async function markBookOrg(orgId: string, source: string): Promise<void> {
  const collection = await bookOrgsCollection();
  await collection.updateOne(
    { orgId },
    { $setOnInsert: { orgId, source, createdAt: new Date().toISOString() } },
    { upsert: true },
  );
}

// ------------------------------------------------- books in the register

/** Put an org's first book in the register. It takes the org's id. Safe to repeat. */
async function registerFirstBook(org: OrgDoc, source: string): Promise<void> {
  const orgId = String(org._id);
  await getRedOrg().registerItem({
    ...bookRef(orgId),
    orgId,
    name: org.name || "Untitled book",
    url: `${getConfig().publicUrl}/?org=${orgId}`,
    visibility: "private",
    createdBy: String(org.ownerId),
  });
  await markBookOrg(orgId, source);
}

async function markRegistered(orgId: string): Promise<void> {
  const collection = await bookOrgsCollection();
  await collection.updateOne({ orgId }, { $set: { registeredAt: new Date().toISOString() } });
}

/**
 * Register the books that existed before the register did.
 *
 * Books are private, so everyone who can open one today is given access by
 * name first: the same viewing and editing they have now, and managing if
 * their role let them manage the org's members. Owners and admins always have
 * full access and need nothing written.
 *
 * It runs once per book and then leaves it alone, so a person whose access is
 * later taken away does not get it back. A book that fails is logged and
 * tried again without holding up the others.
 */
export async function registerExistingBooks(orgIdsWithRecords: readonly string[]): Promise<void> {
  const redOrg = getRedOrg();
  const collection = await bookOrgsCollection();
  const known = await collection.find({}).toArray();
  const done = new Set(known.filter((book) => book.registeredAt).map((book) => book.orgId));
  const waiting = new Set([...known.map((book) => book.orgId), ...orgIdsWithRecords]);

  for (const orgId of waiting) {
    if (done.has(orgId)) continue;
    try {
      const org = (await redOrg.getOrg(orgId)) as unknown as OrgDoc | null;
      if (!org) throw new Error("The org is not in the directory");
      await registerFirstBook(org, "records");
      for (const member of await listOrgMembers(orgId, { strict: true })) {
        const full = member.isOwner || member.roleSlugs.some((slug) => slug === "owner" || slug === "admin");
        if (full || member.status !== "active") continue;
        const permissions = await redOrg.getUserPermissions("org", orgId, member.userId);
        await redOrg.grantItem(
          {
            ...bookRef(orgId),
            principal: itemPrincipalForUser(member.userId),
            permissions: [
              "book:view",
              "book:edit",
              ...(permissions.includes("org:manage_members") ? ["book:manage"] : []),
            ],
          },
          String(org.ownerId),
        );
      }
      await markRegistered(orgId);
      logInfo("Registered an existing book", { orgId });
    } catch (error) {
      logWarn("Could not register an existing book", {
        orgId,
        error: error instanceof Error ? error.message : "unknown error",
      });
    }
  }
}

/** Orgs where this person may start a book: any org role that can edit an open book. */
export async function listOrgsForNewBook(
  principal: Principal,
): Promise<Array<{ orgId: string; orgName: string }>> {
  if (!getConfig().multipleBooks) return [];
  const redOrg = getRedOrg();
  const orgs = ((await redOrg.getUserOrgs(principal.userId)) as unknown as OrgDoc[]).filter(
    (org) => !org.status || org.status === "active",
  );
  const allowed = await Promise.all(
    orgs.map(async (org) => {
      if (String(org.ownerId ?? "") === principal.userId) return true;
      const orgId = String(org._id);
      const [member, roles] = await Promise.all([
        redOrg.getMember("org", orgId, principal.userId),
        orgRoles(orgId),
      ]);
      const held = new Set(((member as unknown as MemberDoc | null)?.roleIds ?? []).map(String));
      return roles.some(
        (role) => held.has(String(role._id)) && bookPermissionsForRole(role.slug ?? "").includes("book:edit"),
      );
    }),
  );
  return orgs
    .filter((_, index) => allowed[index])
    .map((org) => ({ orgId: String(org._id), orgName: org.name || "Untitled org" }));
}

/** Start another book in an org. The caller has already been allowed to. */
export async function createBook(
  orgId: string,
  name: string,
  visibility: ItemVisibility,
  principal: Principal,
): Promise<string> {
  const bookId = String(new Types.ObjectId());
  await getRedOrg().registerItem({
    ...bookRef(bookId),
    orgId,
    name,
    url: `${getConfig().publicUrl}/?org=${bookId}`,
    visibility,
    createdBy: principal.userId,
  });
  logInfo("Book created", { orgId, bookId, actorId: principal.userId });
  return bookId;
}

/** What a role gives on a book. A custom role starts with viewing. */
export function bookPermissionsForRole(roleSlug: string): string[] {
  return REDBOOK_ROLE_BINDINGS.find((role) => role.roleSlug === roleSlug)?.permissions ?? ["book:view"];
}

export interface BookGrant {
  principal: string;
  permissions: string[];
}

/** Who has been given access to a book, and the org's teams that could be. */
export async function loadBookSharing(
  membership: OrgMembership,
  principal: Principal,
): Promise<{ visibility: ItemVisibility; grants: BookGrant[]; teams: Array<{ id: string; name: string }> }> {
  const redOrg = getRedOrg();
  const ref = bookRef(membership.bookId);
  const [item, grants, teams] = await Promise.all([
    redOrg.getItem(ref),
    redOrg.listItemGrants(ref, principal.userId),
    redOrg.getOrgTeams(membership.orgId),
  ]);
  return {
    visibility: item?.visibility ?? "private",
    grants: grants.map((grant) => ({ principal: grant.principal, permissions: [...grant.permissions] })),
    teams: teams.map((team) => ({ id: String(team._id), name: team.name })),
  };
}

// ------------------------------------------------------- pending membership

interface PendingMember {
  email: string;
  orgId: string;
  createdAt: string;
  /** Role slug granted when the seat converts. Absent means plain member. */
  roleSlug?: string;
  /** userId of the org member who created the seat, for the audit trail. */
  invitedBy?: string;
  /** The book the seat is for. Absent means the org's first book. */
  bookId?: string;
}

/**
 * A seated member whose ecosystem identity does not exist yet.
 *
 * redOrg keys membership by `userId`, and redBook will not mint identities in
 * the shared directory just to seed a placeholder. So an email that does not
 * resolve is parked here and converted into a real membership the first time
 * someone signs in with it. The rows live in redBook's own database because
 * they are a redBook seating mechanism, but the `orgId` they carry is the
 * shared directory's org id.
 */
async function pendingCollection() {
  const db = await connectMongo();
  return db.collection<PendingMember>("org_pending_members");
}

export async function addPendingMember(
  email: string,
  orgId: string,
  options?: { roleSlug?: string; invitedBy?: string; bookId?: string },
): Promise<void> {
  const collection = await pendingCollection();
  const normalized = email.toLowerCase();
  await collection.updateOne(
    { email: normalized, orgId },
    {
      $setOnInsert: { email: normalized, orgId, createdAt: new Date().toISOString() },
      ...(options?.roleSlug || options?.invitedBy || options?.bookId
        ? {
            $set: {
              ...(options.roleSlug ? { roleSlug: options.roleSlug } : {}),
              ...(options.invitedBy ? { invitedBy: options.invitedBy } : {}),
              ...(options.bookId ? { bookId: options.bookId } : {}),
            },
          }
        : {}),
    },
    { upsert: true },
  );
}

export async function listPendingMembers(orgId: string): Promise<PendingMember[]> {
  const collection = await pendingCollection();
  return collection.find({ orgId }).toArray();
}

/**
 * Point a pending seat at a different email. This is the fix for a seat
 * created with a placeholder or a typo: the seat, its org, and its role all
 * survive, only the address it is waiting for changes.
 */
export async function updatePendingMemberEmail(
  orgId: string,
  currentEmail: string,
  newEmail: string,
): Promise<boolean> {
  const collection = await pendingCollection();
  const result = await collection.updateOne(
    { email: currentEmail.toLowerCase(), orgId },
    { $set: { email: newEmail.toLowerCase() } },
  );
  return result.matchedCount > 0;
}

export async function removePendingMember(orgId: string, email: string): Promise<boolean> {
  const collection = await pendingCollection();
  const result = await collection.deleteOne({ email: email.toLowerCase(), orgId });
  return result.deletedCount > 0;
}

/**
 * Convert a pending row into real membership when its person finally appears,
 * and give them the book the seat was for. Whether they joined anything.
 */
async function claimPendingMembership(principal: Principal): Promise<boolean> {
  const collection = await pendingCollection();
  const pending = await collection.findOne({ email: principal.email.toLowerCase() });
  if (!pending) return false;

  const redOrg = getRedOrg();
  const org = (await redOrg.getOrg(pending.orgId)) as unknown as OrgDoc | null;
  if (!org) {
    await collection.deleteOne({ email: pending.email, orgId: pending.orgId });
    return false;
  }

  await addMemberToOrg(
    pending.orgId,
    principal.userId,
    String(org.ownerId ?? principal.userId),
    pending.roleSlug || "member",
  );
  // Given on the inviter's authority as it stands now, so a seat left behind
  // by someone who has since lost the book opens nothing.
  await giveBookAccess(
    pending.bookId ?? pending.orgId,
    principal.userId,
    pending.roleSlug || "member",
    pending.invitedBy ?? String(org.ownerId ?? ""),
  );
  await collection.deleteOne({ email: pending.email, orgId: pending.orgId });
  logInfo("Pending member claimed their seat", { orgId: pending.orgId, email: pending.email });
  return true;
}

// ------------------------------------------------------------- bootstrapping

/** Their membership, unless they left. redOrg keeps the record of someone who did. */
async function currentMember(orgId: string, userId: string): Promise<MemberDoc | null> {
  const member = (await getRedOrg().getMember("org", orgId, userId)) as unknown as MemberDoc | null;
  return member && member.status !== "left" ? member : null;
}

/** Add a user to an org with the given role, tolerating an existing membership. */
async function addMemberToOrg(
  orgId: string,
  userId: string,
  actorId: string,
  roleSlug = "member",
): Promise<void> {
  const redOrg = getRedOrg();
  try {
    if (await currentMember(orgId, userId)) return;
    const roles = (await redOrg.getRoles("org", orgId)) as unknown as Array<{ _id: unknown; slug?: string }>;
    const role =
      roles.find((candidate) => candidate.slug === roleSlug) ??
      roles.find((candidate) => candidate.slug === "member");
    await redOrg.addMember("org", orgId, userId, role ? [String(role._id)] : [], actorId);
  } catch (error) {
    logWarn("Could not add org member", {
      orgId,
      userId,
      error: error instanceof Error ? error.message : "unknown error",
    });
  }
}

/** Give a new member the book they were invited to. Logged rather than thrown: they are in the org either way. */
async function giveBookAccess(
  bookId: string,
  userId: string,
  roleSlug: string,
  actorId: string,
): Promise<void> {
  try {
    await getRedOrg().grantItem(
      {
        ...bookRef(bookId),
        principal: itemPrincipalForUser(userId),
        permissions: bookPermissionsForRole(roleSlug),
      },
      actorId,
    );
  } catch (error) {
    logWarn("Could not give a new member access to the book", {
      bookId,
      userId,
      error: error instanceof Error ? error.message : "unknown error",
    });
  }
}

/**
 * Create the default org and seat its configured members.
 *
 * Ownership goes to the first configured email that actually resolves in the
 * directory (George), falling back to whoever triggered the bootstrap — so
 * the org is not accidentally owned by a passing service principal.
 *
 * In the integrated world this only runs on a fresh directory where the
 * default org does not exist yet (a new deployment), never in production:
 * the FinThrive org was bridged into the shared directory by migration.
 */
async function createDefaultOrg(principal: Principal): Promise<void> {
  const config = getConfig();
  const redOrg = getRedOrg();

  const resolved = await resolveUserIdsByEmail(config.orgMemberEmails, config);
  const ownerId =
    config.orgMemberEmails.map((email) => resolved.get(email)).find(Boolean) || principal.userId;

  const { org } = await redOrg.createOrg(
    { name: config.defaultOrgName, slug: config.defaultOrgSlug },
    ownerId,
  );
  const orgId = String((org as unknown as OrgDoc)._id);
  await registerFirstBook(org as unknown as OrgDoc, "bootstrap");

  for (const email of config.orgMemberEmails) {
    const userId = resolved.get(email);
    if (userId) {
      if (userId !== ownerId) {
        await addMemberToOrg(orgId, userId, ownerId);
        await giveBookAccess(orgId, userId, "member", ownerId);
      }
    } else {
      await addPendingMember(email, orgId);
    }
  }

  logInfo("Bootstrapped the default org", {
    orgId,
    slug: config.defaultOrgSlug,
    ownerId,
    seated: [...resolved.keys()],
    pending: config.orgMemberEmails.filter((email) => !resolved.has(email)),
  });
  await markRegistered(orgId);
}

/** Find or start the caller's own book, for someone who can open no other. */
async function startFirstBook(principal: Principal): Promise<void> {
  if (await claimPendingMembership(principal)) return;

  const config = getConfig();
  const redOrg = getRedOrg();
  const existing = (await redOrg.getOrgBySlug(config.defaultOrgSlug)) as unknown as OrgDoc | null;
  if (!existing) {
    await createDefaultOrg(principal);
    return;
  }
  // The default org exists but this principal cannot open its book. Joining
  // is NOT automatic: that would make every ecosystem account a member of
  // George's book. They get the one personal space every app shares.
  const { org } = await redOrg.ensurePersonalOrg(principal.userId, { name: `${principal.email}'s book` });
  await registerFirstBook(org as unknown as OrgDoc, "bootstrap");
  await markRegistered(String(org._id));
}

/**
 * Resolve the book a request operates in.
 *
 * `requestedRef` may be a book id, or an org slug, which means that org's
 * first book (header, query parameter, or cookie, resolved by the caller). It
 * is honoured only when it names a book the principal may open. An id must
 * match exactly: a write aimed at a book someone has just lost must fail, not
 * land in another one.
 *
 * With no ref, the default is a book in an org the principal owns, which
 * keeps a person landing in their own book.
 */
export async function resolveActiveOrg(
  principal: Principal,
  requestedRef?: string | null,
): Promise<{ membership: OrgMembership; memberships: OrgMembership[] } | null> {
  let memberships = await resolveBooks(principal);
  if (memberships.length === 0) {
    await startFirstBook(principal);
    memberships = await resolveBooks(principal);
  }
  if (memberships.length === 0) return null;

  if (requestedRef) {
    const inOrg = memberships.filter((membership) => membership.orgSlug === requestedRef);
    const match =
      memberships.find((membership) => membership.bookId === requestedRef) ??
      inOrg.find((membership) => membership.bookId === membership.orgId) ??
      inOrg[0];
    return match ? { membership: match, memberships } : null;
  }

  return { membership: memberships.find((membership) => membership.isOwner) ?? memberships[0], memberships };
}

// ---------------------------------------------------------- members surface

export interface OrgMemberView {
  userId: string;
  email: string | null;
  name: string | null;
  roleSlugs: string[];
  status: string;
  isOwner: boolean;
  joinedAt: string | null;
}

interface MemberDoc {
  userId?: unknown;
  roleIds?: unknown[];
  status?: string;
  joinedAt?: unknown;
  createdAt?: unknown;
}

interface RoleDoc {
  _id: unknown;
  slug?: string;
  name?: string;
  position?: number;
}

async function orgRoles(orgId: string): Promise<RoleDoc[]> {
  return (await getRedOrg().getRoles("org", orgId)) as unknown as RoleDoc[];
}

/**
 * Whether this id may own something in this org. Owners are references, so a
 * write is checked against the directory rather than trusted from the form.
 */
export async function isOrgMember(orgId: string, userId: string): Promise<boolean> {
  if (!Types.ObjectId.isValid(userId)) return false;
  return Boolean(await currentMember(orgId, userId));
}

/** The active org's real memberships, with people resolved from redauth. */
export async function listOrgMembers(orgId: string, { strict = false } = {}): Promise<OrgMemberView[]> {
  const redOrg = getRedOrg();
  const org = (await redOrg.getOrg(orgId)) as unknown as OrgDoc | null;
  const ownerId = org ? String(org.ownerId ?? "") : "";
  const { members } = await redOrg.getMembers("org", orgId, { page: 1, limit: 200 });
  const roles = await orgRoles(orgId);
  const roleSlugById = new Map(roles.map((role) => [String(role._id), role.slug || ""]));
  const people = await resolvePeopleByUserId(
    members.map((member) => String((member as unknown as MemberDoc).userId ?? "")),
    undefined,
    { strict },
  );

  const views: OrgMemberView[] = members.map((member) => {
    const doc = member as unknown as MemberDoc;
    const userId = String(doc.userId ?? "");
    const person = people.get(userId);
    return {
      userId,
      email: person?.email ?? null,
      name: person?.name ?? null,
      roleSlugs: (doc.roleIds ?? []).map((id) => roleSlugById.get(String(id)) || "").filter(Boolean),
      status: doc.status || "active",
      isOwner: userId === ownerId,
      joinedAt: doc.joinedAt ? String(doc.joinedAt) : doc.createdAt ? String(doc.createdAt) : null,
    };
  });

  return views.sort((a, b) => {
    if (a.isOwner !== b.isOwner) return a.isOwner ? -1 : 1;
    return (a.email ?? a.userId).localeCompare(b.email ?? b.userId);
  });
}

/** Roles an owner may hand out from the members page. Owner itself is never offered. */
export async function listInvitableRoles(orgId: string): Promise<Array<{ slug: string; name: string }>> {
  const roles = await orgRoles(orgId);
  return roles
    .filter((role) => role.slug && role.slug !== "owner")
    .sort((a, b) => (a.position ?? 99) - (b.position ?? 99))
    .map((role) => ({ slug: role.slug as string, name: role.name || (role.slug as string) }));
}

/** The caller's effective permissions in one org, straight from the directory. */
export async function getOrgPermissions(orgId: string, userId: string): Promise<string[]> {
  try {
    return await getRedOrg().getUserPermissions("org", orgId, userId);
  } catch (error) {
    logWarn("Could not resolve org permissions", {
      orgId,
      userId,
      error: error instanceof Error ? error.message : "unknown error",
    });
    return [];
  }
}

/**
 * Record a member change in the directory's own audit log, with who did it.
 * Best effort by design: a failed audit write must never fail the change
 * itself, so it logs and moves on.
 */
async function recordOrgAudit(
  action: "member:added" | "member:removed" | "invite:created" | "invite:revoked",
  orgId: string,
  actorId: string,
  description: string,
  targetId?: string,
): Promise<void> {
  try {
    const scopeId = new Types.ObjectId(orgId);
    await getRedOrg().audit({
      action,
      description,
      actorId,
      actorType: "user",
      scope: "org",
      scopeId,
      organizationId: scopeId,
      targetType: "member",
      targetId,
    });
  } catch (error) {
    logWarn("Could not write org audit entry", {
      orgId,
      action,
      error: error instanceof Error ? error.message : "unknown error",
    });
  }
}

export type InviteOutcome =
  | { outcome: "added"; userId: string }
  | { outcome: "pending" }
  | { outcome: "already-member"; userId: string };

/**
 * Seat a person in an org by email, from the product.
 *
 * If the email already belongs to an ecosystem account, the membership is
 * created immediately with the chosen role. If it does not resolve yet, the
 * seat is parked as a pending member and converts on that person's first
 * sign-in with the exact email, the same mechanism the original FinThrive
 * bootstrap used for Josh's placeholder seat.
 */
export async function inviteOrgMember(
  orgId: string,
  email: string,
  roleSlug: string,
  actor: Principal,
  bookId: string,
): Promise<InviteOutcome> {
  const normalized = email.toLowerCase();
  const config = getConfig();
  const resolved = await resolveUserIdsByEmail([normalized], config);
  const userId = resolved.get(normalized);

  if (userId) {
    if (await currentMember(orgId, userId)) return { outcome: "already-member", userId };
    await addMemberToOrg(orgId, userId, actor.userId, roleSlug);
    const created = await getRedOrg().getMember("org", orgId, userId);
    if (created) {
      await giveBookAccess(bookId, userId, roleSlug, actor.userId);
      await recordOrgAudit("member:added", orgId, actor.userId, `Seated ${normalized} with role ${roleSlug}`, userId);
      logInfo("Org member seated by email", { orgId, email: normalized, roleSlug, actorId: actor.userId });
      return { outcome: "added", userId };
    }
  }

  await addPendingMember(normalized, orgId, { roleSlug, invitedBy: actor.userId, bookId });
  await recordOrgAudit("invite:created", orgId, actor.userId, `Pending seat created for ${normalized} with role ${roleSlug}`);
  logInfo("Org pending seat created", { orgId, email: normalized, roleSlug, actorId: actor.userId });
  return { outcome: "pending" };
}

/** Change the email a pending seat is waiting for (the Josh placeholder fix). */
export async function changePendingSeatEmail(
  orgId: string,
  currentEmail: string,
  newEmail: string,
  actor: Principal,
): Promise<boolean> {
  const changed = await updatePendingMemberEmail(orgId, currentEmail, newEmail);
  if (changed) {
    await recordOrgAudit(
      "invite:created",
      orgId,
      actor.userId,
      `Pending seat email changed from ${currentEmail.toLowerCase()} to ${newEmail.toLowerCase()}`,
    );
    logInfo("Org pending seat email changed", {
      orgId,
      from: currentEmail.toLowerCase(),
      to: newEmail.toLowerCase(),
      actorId: actor.userId,
    });
  }
  return changed;
}

/** Revoke a pending seat that has not been claimed yet. */
export async function revokePendingSeat(
  orgId: string,
  email: string,
  actor: Principal,
): Promise<boolean> {
  const removed = await removePendingMember(orgId, email);
  if (removed) {
    await recordOrgAudit("invite:revoked", orgId, actor.userId, `Pending seat for ${email.toLowerCase()} revoked`);
    logInfo("Org pending seat revoked", { orgId, email: email.toLowerCase(), actorId: actor.userId });
  }
  return removed;
}

/**
 * Remove a real member from an org. The org owner can never be removed
 * through here: ownership transfer is a different operation with its own
 * flow in the library, and silently orphaning an org's owner would strand
 * every record in it.
 */
export async function removeOrgMember(
  orgId: string,
  userId: string,
  actor: Principal,
): Promise<{ removed: boolean; reason?: string }> {
  const redOrg = getRedOrg();
  const org = (await redOrg.getOrg(orgId)) as unknown as OrgDoc | null;
  if (!org) return { removed: false, reason: "Org not found" };
  if (String(org.ownerId ?? "") === userId) {
    return { removed: false, reason: "The org owner cannot be removed" };
  }
  const existing = await redOrg.getMember("org", orgId, userId);
  if (!existing) return { removed: false, reason: "Not a member of this org" };
  await redOrg.removeMember("org", orgId, userId, actor.userId);
  await recordOrgAudit("member:removed", orgId, actor.userId, `Removed member ${userId}`, userId);
  logInfo("Org member removed", { orgId, userId, actorId: actor.userId });
  return { removed: true };
}
