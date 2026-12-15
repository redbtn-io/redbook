/**
 * Members as owners. An owner is a reference to an org member, keyed by the
 * directory `userId`: the same id the session carries, so "mine" is a plain
 * comparison, and one that survives a member being removed and seated again.
 */

export interface MemberPerson {
  userId: string;
  name: string | null;
  email: string | null;
}

export interface MemberOption {
  id: string;
  label: string;
}

/** Picker labels. Two members with one name are told apart by email. */
export function memberOptions(members: readonly MemberPerson[]): MemberOption[] {
  const base = members.map((member) => member.name ?? member.email ?? "Unknown member");
  return members.map((member, index) => {
    const shared = base.filter((label) => label === base[index]).length > 1;
    return {
      id: member.userId,
      label: shared && member.email ? `${base[index]} (${member.email})` : base[index],
    };
  });
}

export function ownerLabel(
  members: readonly MemberOption[],
  owner: string | undefined,
  legacyOwner?: string,
): string {
  if (!owner) return legacyOwner ? `Unassigned (was ${legacyOwner})` : "Unassigned";
  return members.find((member) => member.id === owner)?.label ?? "Former member";
}

/**
 * The member a free-text owner meant, when exactly one matches by full name
 * or email. A near miss or a tie stays unassigned: the old text is kept, and
 * a wrong guess would put someone's name on an account they do not own.
 */
export function matchLegacyOwner(text: string, members: readonly MemberPerson[]): string | undefined {
  const wanted = text.trim().toLowerCase();
  if (!wanted) return undefined;
  const matches = members.filter(
    (member) =>
      member.name?.trim().toLowerCase() === wanted || member.email?.trim().toLowerCase() === wanted,
  );
  return matches.length === 1 ? matches[0].userId : undefined;
}
