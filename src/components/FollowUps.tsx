"use client";

import { useOptimistic, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Input, Select } from "@redbtn/redstyle";

import { useCanEdit, useSend } from "@/components/ActiveBook";
import type { FollowUp } from "@/lib/crm";
import { formatDate } from "@/lib/format";
import { ownerLabel, type MemberOption } from "@/lib/members";
import { dueLabel, isOverdue } from "@/lib/pipeline";

/** The owner choices: nobody, every member, and a past owner already on the record. */
export function ownerOptions(members: MemberOption[], current?: string) {
  const options = [
    { value: "", label: "Unassigned" },
    ...members.map((member) => ({ value: member.id, label: member.label })),
  ];
  if (current && !members.some((member) => member.id === current)) {
    options.push({ value: current, label: ownerLabel(members, current) });
  }
  return options;
}

/** The done box, shared by the client page and the due queue. */
export function DoneCheckbox({ id, text, done }: { id: string; text: string; done: boolean }) {
  const send = useSend();
  const canEdit = useCanEdit();
  const router = useRouter();
  const [shown, setShown] = useOptimistic(done);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();

  function toggle(next: boolean) {
    setError(undefined);
    startTransition(async () => {
      setShown(next);
      const result = await send(`/api/follow-ups/${id}`, "PATCH", { done: next });
      startTransition(() => {
        if (result.ok) router.refresh();
        else setError(result.error);
      });
    });
  }

  return (
    <span className="flex shrink-0 items-center gap-2">
      {/* The label is the touch target; the box itself is too small for a thumb. */}
      <label className="-m-3 flex h-11 w-11 cursor-pointer items-center justify-center">
        <input
          type="checkbox"
          aria-label={`Done: ${text}`}
          checked={shown}
          disabled={pending || !canEdit}
          onChange={(event) => toggle(event.target.checked)}
          className="h-4 w-4 accent-[var(--accent)]"
        />
      </label>
      {error ? <span className="text-xs text-error">{error}</span> : null}
    </span>
  );
}

export function DueBadge({ dueDate, today }: { dueDate?: string; today: string }) {
  const label = dueLabel(dueDate, today);
  return (
    <span className="inline-flex items-center gap-2 text-xs text-text-muted">
      {isOverdue(dueDate, today) ? <Badge variant="error">{label}</Badge> : <span>{label}</span>}
      {dueDate ? <span>{formatDate(dueDate)}</span> : null}
    </span>
  );
}

function FollowUpForm({
  url,
  method,
  initial,
  members,
  submitLabel,
  onClose,
}: {
  url: string;
  method: "POST" | "PATCH";
  initial: { text: string; dueDate?: string; owner?: string };
  members: MemberOption[];
  submitLabel: string;
  onClose: () => void;
}) {
  const send = useSend();
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [form, setForm] = useState({
    text: initial.text,
    dueDate: initial.dueDate?.slice(0, 10) ?? "",
    owner: initial.owner ?? "",
  });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(undefined);
    // Empty strings go as typed: the API reads one as "clear this field".
    const result = await send(url, method, form);
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onClose();
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <Input
        label="Follow-up"
        required
        value={form.text}
        onChange={(event) => setForm({ ...form, text: event.target.value })}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          label="Due date"
          type="date"
          value={form.dueDate}
          onChange={(event) => setForm({ ...form, dueDate: event.target.value })}
        />
        <Select
          label="Owner"
          value={form.owner}
          onChange={(owner) => setForm({ ...form, owner })}
          options={ownerOptions(members, initial.owner)}
        />
      </div>
      {error ? <p className="text-sm text-error">{error}</p> : null}
      <div className="flex gap-2">
        <Button size="sm" type="submit" disabled={saving || !form.text.trim()}>
          {saving ? "Saving…" : submitLabel}
        </Button>
        <Button size="sm" type="button" variant="ghost" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function FollowUpRow({
  followUp,
  members,
  today,
}: {
  followUp: FollowUp;
  members: MemberOption[];
  today: string;
}) {
  const send = useSend();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const canEdit = useCanEdit();
  const [error, setError] = useState<string>();

  async function remove() {
    const result = await send(`/api/follow-ups/${followUp.id}`, "DELETE");
    if (result.ok) router.refresh();
    else setError(result.error);
  }

  if (editing) {
    return (
      <li className="space-y-2 py-3">
        <FollowUpForm
          url={`/api/follow-ups/${followUp.id}`}
          method="PATCH"
          initial={followUp}
          members={members}
          submitLabel="Save"
          onClose={() => setEditing(false)}
        />
        <Button size="sm" variant="ghost" onClick={remove}>
          Delete follow-up
        </Button>
        {error ? <p className="text-sm text-error">{error}</p> : null}
      </li>
    );
  }

  return (
    <li className="flex items-start gap-3 py-3">
      <span className="pt-0.5">
        <DoneCheckbox id={followUp.id} text={followUp.text} done={followUp.done} />
      </span>
      <div className="min-w-0 flex-1">
        <p
          className={`text-sm [overflow-wrap:anywhere] ${
            followUp.done ? "text-text-muted line-through" : "text-text-primary"
          }`}
        >
          {followUp.text}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted">
          {followUp.done ? (
            <span>Done {formatDate(followUp.completedAt)}</span>
          ) : (
            <DueBadge dueDate={followUp.dueDate} today={today} />
          )}
          <span>{ownerLabel(members, followUp.owner)}</span>
        </p>
      </div>
      {canEdit ? (
        <Button size="sm" variant="ghost" onClick={() => setEditing(true)} aria-label={`Edit ${followUp.text}`}>
          Edit
        </Button>
      ) : null}
    </li>
  );
}

/**
 * What this client is owed. Sits above the tabs rather than inside one, so
 * opening a client answers "what do I owe them" without a click.
 */
export function FollowUpsPanel({
  clientId,
  followUps,
  members,
  currentUserId,
  today,
}: {
  clientId: string;
  followUps: FollowUp[];
  members: MemberOption[];
  currentUserId: string;
  today: string;
}) {
  const [adding, setAdding] = useState(false);
  const canEdit = useCanEdit();
  const open = followUps.filter((followUp) => !followUp.done);
  const done = followUps.filter((followUp) => followUp.done);

  return (
    <Card className="p-4 sm:p-6">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-text-primary">Follow-ups ({open.length} open)</h2>
        {adding || !canEdit ? null : (
          <Button size="sm" onClick={() => setAdding(true)}>
            Add follow-up
          </Button>
        )}
      </div>

      {adding ? (
        <div className="mt-4">
          <FollowUpForm
            url={`/api/clients/${clientId}/follow-ups`}
            method="POST"
            // Starts on whoever is typing, since the queue shows a person
            // their own; unassigned is one choice away.
            initial={{
              text: "",
              owner: members.some((member) => member.id === currentUserId) ? currentUserId : undefined,
            }}
            members={members}
            submitLabel="Add follow-up"
            onClose={() => setAdding(false)}
          />
        </div>
      ) : null}

      {open.length > 0 ? (
        <ul className="mt-2 divide-y divide-border">
          {open.map((followUp) => (
            <FollowUpRow key={followUp.id} followUp={followUp} members={members} today={today} />
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-text-secondary">Nothing open.</p>
      )}

      {done.length > 0 ? (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-text-muted">{done.length} done</summary>
          <ul className="mt-1 divide-y divide-border">
            {done.map((followUp) => (
              <FollowUpRow key={followUp.id} followUp={followUp} members={members} today={today} />
            ))}
          </ul>
        </details>
      ) : null}
    </Card>
  );
}
