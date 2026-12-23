"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Input, Select } from "@redbtn/redstyle";

import { useSend } from "@/components/ActiveBook";
import { MAX_BOOK_NAME, type AccessLevel } from "@/lib/book-access";
import { rememberBook } from "@/lib/org-cookie";

export interface SharingRow {
  /** 'user:<id>' or 'team:<id>', as redOrg names them. */
  principal: string;
  label: string;
  detail?: string;
  level: AccessLevel;
  /** Set for owners and admins, whose access cannot be lowered here. */
  always?: boolean;
}

const LEVEL_OPTIONS: Array<{ value: AccessLevel; label: string }> = [
  { value: "none", label: "Not shared" },
  { value: "view", label: "Can view" },
  { value: "edit", label: "Can edit" },
  { value: "manage", label: "Can manage" },
];

/** Who can open this book: the whole org or not, then people and teams by name. */
export function BookSharing({
  bookId,
  bookName,
  orgName,
  visibility,
  rows,
}: {
  bookId: string;
  bookName: string;
  orgName: string;
  visibility: "org" | "private";
  rows: SharingRow[];
}) {
  const send = useSend();
  const router = useRouter();
  const [name, setName] = useState(bookName);
  // With the book open to the org, having nothing extra is not being shut out.
  const levels = LEVEL_OPTIONS.map((option) =>
    option.value === "none" && visibility === "org" ? { ...option, label: "Same as org" } : option,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function change(url: string, method: "PATCH" | "PUT", body: unknown) {
    setBusy(true);
    setError(undefined);
    const result = await send(url, method, body);
    setBusy(false);
    if (!result.ok) setError(result.error);
    router.refresh();
  }

  return (
    <Card className="p-4 sm:p-6">
      <h2 className="font-semibold text-text-primary">Who can open this book</h2>
      <form
        className="mt-4 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void change(`/api/books/${bookId}`, "PATCH", { name });
        }}
      >
        <div className="min-w-0 flex-1 basis-52">
          <Input label="Book name" value={name} maxLength={MAX_BOOK_NAME} onChange={(event) => setName(event.target.value)} />
        </div>
        <Button type="submit" variant="outline" disabled={busy || !name.trim() || name.trim() === bookName}>
          Rename
        </Button>
      </form>
      <div className="mt-4">
        <Select
          label="Open to"
          value={visibility}
          disabled={busy}
          onChange={(next) => void change(`/api/books/${bookId}`, "PATCH", { visibility: next })}
          options={[
            { value: "private", label: "Only the people and teams below" },
            { value: "org", label: `Everyone in ${orgName}` },
          ]}
        />
        {visibility === "org" ? (
          <p className="mt-2 text-sm text-text-secondary">
            Members can edit and viewers can view. What you set below adds to that.
          </p>
        ) : null}
      </div>
      {error ? <p className="mt-3 text-sm text-error">{error}</p> : null}
      <ul className="mt-4 divide-y divide-border">
        {rows.map((row) => (
          <li key={row.principal} className="flex flex-wrap items-center gap-3 py-3">
            <div className="min-w-0 flex-1 basis-40">
              <p className="truncate text-sm font-medium text-text-primary">{row.label}</p>
              {row.detail ? <p className="truncate text-sm text-text-muted">{row.detail}</p> : null}
            </div>
            {row.always ? (
              <span className="text-sm text-text-secondary">Always has access</span>
            ) : (
              <div className="w-36">
                <Select
                  size="sm"
                  aria-label={`Access for ${row.label}`}
                  className="min-h-11 sm:min-h-0"
                  value={row.level}
                  disabled={busy}
                  onChange={(level) =>
                    void change(`/api/books/${bookId}/access`, "PUT", { principal: row.principal, level })
                  }
                  options={levels}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Start another book. Shown only to people who may. */
export function NewBook({ orgs, orgId }: { orgs: Array<{ orgId: string; orgName: string }>; orgId: string }) {
  const [name, setName] = useState("");
  const [owner, setOwner] = useState(orgs.some((org) => org.orgId === orgId) ? orgId : orgs[0].orgId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch("/api/books", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ orgId: owner, name }),
      });
      const result = (await response.json()) as { bookId?: string; error?: string };
      if (!response.ok || !result.bookId) throw new Error(result.error);
      rememberBook(result.bookId);
      window.location.assign("/");
    } catch (failure) {
      setError((failure instanceof Error && failure.message) || "Could not create the book");
      setBusy(false);
    }
  }

  return (
    <Card className="p-4 sm:p-6">
      <h2 className="font-semibold text-text-primary">New book</h2>
      <p className="mt-1 text-sm text-text-secondary">
        It starts empty and private. The org&apos;s owner and admins can always open it.
      </p>
      <form onSubmit={create} className="mt-4 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Name" required maxLength={MAX_BOOK_NAME} value={name} onChange={(event) => setName(event.target.value)} />
          {orgs.length > 1 ? (
            <Select
              label="Org"
              value={owner}
              onChange={setOwner}
              options={orgs.map((org) => ({ value: org.orgId, label: org.orgName }))}
            />
          ) : null}
        </div>
        {error ? <p className="text-sm text-error">{error}</p> : null}
        <Button type="submit" disabled={busy || !name.trim()}>
          {busy ? "Creating…" : "Create book"}
        </Button>
      </form>
    </Card>
  );
}
