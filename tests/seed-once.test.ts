import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/config", () => ({ getConfig: vi.fn(() => ({ autoSeed: true })) }));
vi.mock("@/lib/logging", () => ({ logInfo: vi.fn() }));
vi.mock("@/lib/repository", () => ({
  countClients: vi.fn(),
  createClient: vi.fn(),
  createContact: vi.fn(),
  createInteraction: vi.fn(),
  createNote: vi.fn(),
  markSeeded: vi.fn(),
  releaseSeedClaim: vi.fn(),
  tryClaimSeed: vi.fn(),
}));

import { ensureSeeded } from "@/lib/seed";
import type { OrgMembership } from "@/lib/authz";
import {
  countClients,
  createClient,
  markSeeded,
  releaseSeedClaim,
  tryClaimSeed,
} from "@/lib/repository";
import type { Principal } from "@/lib/session";

/**
 * Regression tests for the resurrecting demo data bug (audit run 96):
 * ensureSeeded used to re-seed whenever countClients()===0, so deleting
 * every client brought the seed data back on the next load. The fix is a
 * persistent seeded-once marker: seeding requires winning tryClaimSeed,
 * and an org that already has clients only gets the marker backfilled.
 */
const membership: OrgMembership = {
  bookId: "org-1",
  bookName: "org-1",
  permissions: ["book:view", "book:edit", "book:manage"],
  orgId: "org-1",
  orgName: "FinThrive",
  orgSlug: "finthrive",
  isOwner: true,
};
const principal: Principal = { userId: "user-1", email: "george@redbtn.io", via: "cookie" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(markSeeded).mockResolvedValue(undefined);
  vi.mocked(releaseSeedClaim).mockResolvedValue(undefined);
  vi.mocked(createClient).mockImplementation(async (_m, _p, input) => ({
    id: `client-${input.name}`,
    orgId: membership.orgId,
    createdBy: principal.userId,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...input,
    tags: input.tags ?? [],
  }) as never);
});

describe("ensureSeeded seeded-once marker", () => {
  it("seeds a brand-new empty org that wins the claim", async () => {
    vi.mocked(countClients).mockResolvedValue(0);
    vi.mocked(tryClaimSeed).mockResolvedValue(true);

    await expect(ensureSeeded(membership, principal)).resolves.toBe(true);
    expect(tryClaimSeed).toHaveBeenCalledTimes(1);
    expect(createClient).toHaveBeenCalled();
    expect(releaseSeedClaim).not.toHaveBeenCalled();
  });

  it("does not resurrect seed data after every client was deleted (marker already claimed)", async () => {
    // The bug scenario: the org was seeded before, the user deleted all
    // clients, so the count is 0 again, but the marker is already taken.
    vi.mocked(countClients).mockResolvedValue(0);
    vi.mocked(tryClaimSeed).mockResolvedValue(false);

    await expect(ensureSeeded(membership, principal)).resolves.toBe(false);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("never seeds an org that has clients, and backfills its marker", async () => {
    vi.mocked(countClients).mockResolvedValue(3);

    await expect(ensureSeeded(membership, principal)).resolves.toBe(false);
    expect(markSeeded).toHaveBeenCalledTimes(1);
    expect(tryClaimSeed).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
  });

  it("releases the claim when writing the seed fails, so a later load can retry", async () => {
    vi.mocked(countClients).mockResolvedValue(0);
    vi.mocked(tryClaimSeed).mockResolvedValue(true);
    vi.mocked(createClient).mockRejectedValue(new Error("mongo down"));

    await expect(ensureSeeded(membership, principal)).rejects.toThrow("mongo down");
    expect(releaseSeedClaim).toHaveBeenCalledTimes(1);
  });
});
