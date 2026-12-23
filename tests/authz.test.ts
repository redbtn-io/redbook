import { describe, expect, it } from "vitest";

import {
  canDeleteClient,
  ownsResource,
  requireBookFilter,
  requireOrgAccess,
  requireOwnership,
  type OrgMembership,
} from "@/lib/authz";
import type { Principal } from "@/lib/session";

const principal: Principal = { userId: "user-1", email: "josh@example.com", via: "cookie" };

const finthrive: OrgMembership = {
  bookId: "org-finthrive",
  bookName: "org-finthrive",
  permissions: ["book:view", "book:edit", "book:manage"],
  orgId: "org-finthrive",
  orgName: "FinThrive",
  orgSlug: "finthrive",
  isOwner: false,
};
const otherOrg: OrgMembership = {
  bookId: "org-rival",
  bookName: "org-rival",
  permissions: ["book:view", "book:edit", "book:manage"],
  orgId: "org-rival",
  orgName: "Rival Co",
  orgSlug: "rival",
  isOwner: true,
};

describe("requireOrgAccess", () => {
  it("allows a member of the org", () => {
    expect(requireOrgAccess(principal, "org-finthrive", [finthrive])).toEqual({ allowed: true });
  });

  it("forbids an org the principal does not belong to", () => {
    // The whole tenancy boundary: a known-good orgId is still refused when the
    // caller's membership list does not contain it.
    expect(requireOrgAccess(principal, "org-rival", [finthrive])).toEqual({
      allowed: false,
      status: 403,
      error: "Forbidden",
    });
  });

  it("distinguishes unauthenticated (401) from forbidden (403)", () => {
    expect(requireOrgAccess(null, "org-finthrive", [finthrive])).toEqual({
      allowed: false,
      status: 401,
      error: "Not authenticated",
    });
  });

  it("forbids a blank org id rather than matching anything", () => {
    expect(requireOrgAccess(principal, "", [finthrive]).allowed).toBe(false);
  });

  it("allows any org in a multi-org membership list", () => {
    expect(requireOrgAccess(principal, "org-rival", [finthrive, otherOrg])).toEqual({ allowed: true });
  });
});

describe("requireBookFilter", () => {
  it("lets only an org's first book match records from before books had ids", () => {
    expect(requireBookFilter(finthrive)).toEqual({
      orgId: "org-finthrive",
      bookId: { $in: ["org-finthrive", null] },
    });
    expect(requireBookFilter({ ...finthrive, bookId: "book-2" })).toEqual({
      orgId: "org-finthrive",
      bookId: "book-2",
    });
  });

  it("throws rather than returning an unscoped filter", () => {
    // An accidental `{}` here would read every tenant's records at once.
    expect(() => requireBookFilter(null)).toThrow();
    expect(() => requireBookFilter({ ...finthrive, orgId: "" })).toThrow();
    expect(() => requireBookFilter({ ...finthrive, bookId: "" })).toThrow();
  });
});

describe("authorship helpers", () => {
  it("reports who created a record without gating access on it", () => {
    // Authorship is attribution, not permission: a colleague in the same org
    // must still be able to edit a client someone else typed in.
    expect(ownsResource(principal, "user-1")).toBe(true);
    expect(ownsResource(principal, "user-2")).toBe(false);
    expect(ownsResource(null, "user-1")).toBe(false);
  });

  it("still distinguishes 401 from 403 where authorship IS the check", () => {
    expect(requireOwnership(principal, "user-1")).toEqual({ allowed: true });
    expect(requireOwnership(null, "user-1").allowed).toBe(false);
    expect(requireOwnership(principal, "user-2")).toEqual({
      allowed: false,
      status: 403,
      error: "Forbidden",
    });
  });
});

describe("canDeleteClient", () => {
  it("needs manage on the book, whoever owns the org", () => {
    expect(canDeleteClient(finthrive)).toBe(true);
    expect(canDeleteClient({ ...otherOrg, permissions: ["book:view", "book:edit"] })).toBe(false);
  });
});
