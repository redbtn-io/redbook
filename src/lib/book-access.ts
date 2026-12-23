import type { BookPermission } from "@/lib/authz";

export const MAX_BOOK_NAME = 80;

/** The choices the sharing panel offers. Each includes the ones before it. */
export const ACCESS_LEVELS = ["none", "view", "edit", "manage"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

const LADDER: BookPermission[] = ["book:view", "book:edit", "book:manage"];

export function isAccessLevel(value: unknown): value is AccessLevel {
  return ACCESS_LEVELS.includes(value as AccessLevel);
}

export function permissionsForLevel(level: AccessLevel): BookPermission[] {
  return LADDER.slice(0, ACCESS_LEVELS.indexOf(level));
}

export function levelForPermissions(permissions: readonly string[]): AccessLevel {
  if (permissions.includes("book:manage")) return "manage";
  if (permissions.includes("book:edit")) return "edit";
  return permissions.includes("book:view") ? "view" : "none";
}
