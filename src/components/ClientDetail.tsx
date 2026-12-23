"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Badge,
  Button,
  Card,
  Input,
  Label,
  Select,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "@redbtn/redstyle";

import { useCanEdit, useSend } from "@/components/ActiveBook";
import { FollowUpsPanel, ownerOptions } from "@/components/FollowUps";
import { StageSelect } from "@/components/StageSelect";
import {
  CLIENT_STATUSES,
  INTERACTION_TYPES,
  type Client,
  type ClientStatus,
  type Contact,
  type FollowUp,
  type Interaction,
  type InteractionType,
  type Note,
} from "@/lib/crm";
import {
  INTERACTION_LABELS,
  STATUS_LABELS,
  STATUS_VARIANTS,
  formatCurrency,
  formatDate,
  formatDateTime,
  relativeDays,
} from "@/lib/format";
import { ownerLabel, type MemberOption } from "@/lib/members";
import { dueLabel, type PipelineConfig } from "@/lib/pipeline";

interface Props {
  client: Client;
  contacts: Contact[];
  notes: Note[];
  interactions: Interaction[];
  followUps: FollowUp[];
  members: MemberOption[];
  currentUserId: string;
  pipeline: PipelineConfig;
  /** The current calendar day, YYYY-MM-DD, in the configured time zone. */
  today: string;
  /** Owner and admin roles only; the DELETE route enforces the same rule. */
  canDelete: boolean;
}

export function ClientDetail({
  client,
  contacts,
  notes,
  interactions,
  followUps,
  members,
  currentUserId,
  pipeline,
  today,
  canDelete,
}: Props) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const canEdit = useCanEdit();

  return (
    <div className="space-y-6 select-content">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold text-text-primary [overflow-wrap:anywhere]">
              {client.name}
            </h1>
            <Badge variant={STATUS_VARIANTS[client.status]}>{STATUS_LABELS[client.status]}</Badge>
          </div>
          {client.industry ? <p className="mt-1 text-text-secondary">{client.industry}</p> : null}
          {client.website ? (
            <a
              href={client.website}
              target="_blank"
              rel="noreferrer noopener"
              className="mt-1 inline-block text-sm text-accent-text hover:underline"
            >
              {client.website}
            </a>
          ) : null}
        </div>
        <dl className="grid w-full grid-cols-2 gap-x-6 gap-y-2 text-sm sm:w-auto sm:grid-cols-3">
          <div>
            <dt className="text-text-muted">ARR</dt>
            <dd className="text-text-primary">{formatCurrency(client.arr)}</dd>
          </div>
          <div>
            <dt className="text-text-muted">Renewal</dt>
            <dd className="text-text-primary">
              {formatDate(client.renewalDate)}
              {client.renewalDate ? (
                <span className="block text-xs text-text-muted">{relativeDays(client.renewalDate)}</span>
              ) : null}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted">Owner</dt>
            <dd className="text-text-primary [overflow-wrap:anywhere]">
              {ownerLabel(members, client.owner, client.legacyOwner)}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted">Expected value</dt>
            <dd className="text-text-primary">{formatCurrency(client.expectedValue)}</dd>
          </div>
          <div>
            <dt className="text-text-muted">Expected close</dt>
            <dd className="text-text-primary">{formatDate(client.expectedCloseDate)}</dd>
          </div>
          <div>
            <dt className="text-text-muted">Stage</dt>
            <dd className="mt-1">
              <StageSelect
                clientId={client.id}
                clientName={client.name}
                stage={client.pipelineStage}
                pipeline={pipeline}
              />
            </dd>
          </div>
        </dl>
      </header>

      {client.summary ? (
        <Card className="p-4 sm:p-6">
          <h2 className="text-sm font-medium text-text-muted">Account summary</h2>
          <p className="prose-plain mt-2 text-sm text-text-secondary">{client.summary}</p>
        </Card>
      ) : null}

      {client.tags.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {client.tags.map((tag) => (
            <Badge key={tag} variant="secondary">
              {tag}
            </Badge>
          ))}
        </div>
      ) : null}

      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setEditing((open) => !open)}>
            {editing ? "Cancel editing" : "Edit client"}
          </Button>
        </div>
      ) : null}

      {editing ? (
        <EditClientForm
          client={client}
          members={members}
          onDone={() => {
            setEditing(false);
            router.refresh();
          }}
        />
      ) : null}

      <FollowUpsPanel
        clientId={client.id}
        followUps={followUps}
        members={members}
        currentUserId={currentUserId}
        today={today}
      />

      <Tabs defaultValue="interactions">
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="interactions">Interactions ({interactions.length})</TabsTrigger>
          <TabsTrigger value="contacts">Contacts ({contacts.length})</TabsTrigger>
          <TabsTrigger value="notes">Notes ({notes.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="interactions">
          <InteractionsPanel
            clientId={client.id}
            interactions={interactions}
            today={today}
            onChange={() => router.refresh()}
          />
        </TabsContent>
        <TabsContent value="contacts">
          <ContactsPanel clientId={client.id} contacts={contacts} onChange={() => router.refresh()} />
        </TabsContent>
        <TabsContent value="notes">
          <NotesPanel clientId={client.id} notes={notes} onChange={() => router.refresh()} />
        </TabsContent>
      </Tabs>

      {canDelete ? (
        <DeleteClientZone
          client={client}
          counts={{
            contacts: contacts.length,
            notes: notes.length,
            interactions: interactions.length,
            followUps: followUps.length,
          }}
        />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------- edit client

/**
 * The whole client record in one form, wired to the PATCH route that has
 * existed since before the UI did. Validation is the API's: the form sends
 * what the user typed and shows the API's message inline when it refuses
 * (a negative ARR, a bad date), so the product and the API can never drift
 * into two definitions of a valid client.
 */
function EditClientForm({
  client,
  members,
  onDone,
}: {
  client: Client;
  members: MemberOption[];
  onDone: () => void;
}) {
  const send = useSend();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: client.name,
    status: client.status,
    owner: client.owner ?? "",
    industry: client.industry ?? "",
    website: client.website ?? "",
    expectedValue: client.expectedValue === undefined ? "" : String(client.expectedValue),
    expectedCloseDate: client.expectedCloseDate?.slice(0, 10) ?? "",
    arr: client.arr === undefined ? "" : String(client.arr),
    renewalDate: client.renewalDate ? client.renewalDate.slice(0, 10) : "",
    tags: client.tags.join(", "),
    summary: client.summary ?? "",
  });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const result = await send(`/api/clients/${client.id}`, "PATCH", {
      name: form.name,
      status: form.status,
      // Fields go as typed, empty strings included: the validator reads an
      // empty string as "clear this field" in partial mode, while an absent
      // key would leave the old value in place, so an emptied ARR would
      // quietly come back.
      owner: form.owner,
      industry: form.industry,
      website: form.website,
      summary: form.summary,
      expectedValue: form.expectedValue,
      expectedCloseDate: form.expectedCloseDate,
      arr: form.arr,
      renewalDate: form.renewalDate,
      tags: splitLines(form.tags),
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error ?? "Could not save the client");
      return;
    }
    onDone();
  }

  return (
    <Card className="p-4 sm:p-6">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            label="Name"
            required
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
          <div>
            <Label htmlFor="edit-status">Status</Label>
            <Select
              value={form.status}
              onChange={(value) => setForm({ ...form, status: value as ClientStatus })}
              options={CLIENT_STATUSES.map((status) => ({
                value: status,
                label: STATUS_LABELS[status],
              }))}
            />
          </div>
          <Select
            label="Owner"
            value={form.owner}
            onChange={(owner) => setForm({ ...form, owner })}
            options={ownerOptions(members, client.owner)}
          />
          <Input
            label="Industry"
            value={form.industry}
            onChange={(event) => setForm({ ...form, industry: event.target.value })}
          />
          <Input
            label="Website"
            value={form.website}
            onChange={(event) => setForm({ ...form, website: event.target.value })}
            placeholder="https://example.com"
          />
          <Input
            label="Expected value (USD)"
            type="number"
            value={form.expectedValue}
            onChange={(event) => setForm({ ...form, expectedValue: event.target.value })}
            placeholder="12000"
          />
          <Input
            label="Expected close date"
            type="date"
            value={form.expectedCloseDate}
            onChange={(event) => setForm({ ...form, expectedCloseDate: event.target.value })}
          />
          <Input
            label="ARR (USD)"
            type="number"
            value={form.arr}
            onChange={(event) => setForm({ ...form, arr: event.target.value })}
            placeholder="240000"
          />
          <Input
            label="Renewal date"
            type="date"
            value={form.renewalDate}
            onChange={(event) => setForm({ ...form, renewalDate: event.target.value })}
          />
          <Input
            label="Tags (comma separated)"
            value={form.tags}
            onChange={(event) => setForm({ ...form, tags: event.target.value })}
            placeholder="enterprise, rcm"
          />
        </div>
        <Textarea
          label="Summary"
          rows={4}
          value={form.summary}
          onChange={(event) => setForm({ ...form, summary: event.target.value })}
          placeholder="What matters about this account?"
        />
        {error ? <p className="text-sm text-error">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={saving || !form.name.trim()}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
          <Button type="button" variant="ghost" onClick={onDone} disabled={saving}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

// ----------------------------------------------------------- delete client

function counted(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * The removal path the product was missing. Rendered only for owner and
 * admin roles, and the DELETE route enforces the same rule server-side.
 * The confirmation names the client and states the real cascade counts,
 * loaded with the page, so nobody deletes a book of business by accident
 * or in ignorance of what goes with it.
 */
function DeleteClientZone({
  client,
  counts,
}: {
  client: Client;
  counts: { contacts: number; notes: number; interactions: number; followUps: number };
}) {
  const send = useSend();
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirmDelete() {
    setDeleting(true);
    setError(null);
    const result = await send(`/api/clients/${client.id}`, "DELETE");
    if (!result.ok) {
      setDeleting(false);
      setError(result.error ?? "Could not delete the client");
      return;
    }
    router.push("/");
    router.refresh();
  }

  return (
    <Card className="border-error/40 p-4 sm:p-6">
      <h2 className="text-sm font-medium text-text-primary">Delete this client</h2>
      <p className="mt-1 text-sm text-text-secondary">
        Deleting a client removes it and everything under it from the book. This cannot be undone.
      </p>
      {confirming ? (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-text-primary">
            Delete {client.name}? This will permanently delete {client.name} and its{" "}
            {counted(counts.contacts, "contact", "contacts")},{" "}
            {counted(counts.notes, "note", "notes")},{" "}
            {counted(counts.interactions, "interaction", "interactions")}, and{" "}
            {counted(counts.followUps, "follow-up", "follow-ups")}.
          </p>
          {error ? <p className="text-sm text-error">{error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button variant="destructive" onClick={confirmDelete} disabled={deleting}>
              {deleting ? "Deleting…" : `Delete ${client.name}`}
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(false)} disabled={deleting}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-4">
          <Button variant="destructive" onClick={() => setConfirming(true)}>
            Delete client
          </Button>
        </div>
      )}
    </Card>
  );
}

// ------------------------------------------------------------ interactions

function InteractionsPanel({
  clientId,
  interactions,
  today,
  onChange,
}: {
  clientId: string;
  interactions: Interaction[];
  today: string;
  onChange: () => void;
}) {
  const send = useSend();
  const canEdit = useCanEdit();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    type: "call" as InteractionType,
    subject: "",
    occurredAt: new Date().toISOString().slice(0, 10),
    participants: "",
    summary: "",
    transcript: "",
    followUps: "",
  });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const result = await send(`/api/clients/${clientId}/interactions`, "POST", {
      type: form.type,
      subject: form.subject,
      occurredAt: form.occurredAt ? new Date(`${form.occurredAt}T12:00:00Z`).toISOString() : undefined,
      participants: splitLines(form.participants),
      summary: form.summary || undefined,
      transcript: form.transcript || undefined,
      // Newlines only: a comma inside a sentence is not a second follow-up.
      followUps: form.followUps.split("\n"),
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error ?? "Could not log the interaction");
      return;
    }
    setForm({ ...form, subject: "", participants: "", summary: "", transcript: "", followUps: "" });
    setOpen(false);
    onChange();
  }

  return (
    <div className="space-y-4">
      {canEdit ? (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setOpen((value) => !value)}>
            {open ? "Cancel" : "Log interaction"}
          </Button>
        </div>
      ) : null}

      {open ? (
        <Card className="p-4 sm:p-6">
          <form onSubmit={submit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <Label htmlFor="type">Type</Label>
                <Select
                  value={form.type}
                  onChange={(value) => setForm({ ...form, type: value as InteractionType })}
                  options={INTERACTION_TYPES.map((type) => ({
                    value: type,
                    label: INTERACTION_LABELS[type],
                  }))}
                />
              </div>
              <div className="sm:col-span-2">
                <Input
                  label="Subject"
                  required
                  value={form.subject}
                  onChange={(event) => setForm({ ...form, subject: event.target.value })}
                  placeholder="Quarterly business review"
                />
              </div>
              <Input
                label="Date"
                type="date"
                value={form.occurredAt}
                onChange={(event) => setForm({ ...form, occurredAt: event.target.value })}
              />
              <div className="sm:col-span-2">
                <Input
                  label="Participants (one per line or comma separated)"
                  value={form.participants}
                  onChange={(event) => setForm({ ...form, participants: event.target.value })}
                  placeholder="Dana Whitfield, Josh"
                />
              </div>
            </div>
            <Textarea
              label="Summary"
              rows={3}
              value={form.summary}
              onChange={(event) => setForm({ ...form, summary: event.target.value })}
              placeholder="What happened, and what changed as a result?"
            />
            <Textarea
              label="Transcript or long-form notes"
              rows={5}
              value={form.transcript}
              onChange={(event) => setForm({ ...form, transcript: event.target.value })}
              placeholder="Paste the transcript here."
            />
            <Textarea
              label="Follow-ups (one per line)"
              rows={3}
              value={form.followUps}
              onChange={(event) => setForm({ ...form, followUps: event.target.value })}
            />
            {error ? <p className="text-sm text-error">{error}</p> : null}
            <Button type="submit" disabled={saving || !form.subject.trim()}>
              {saving ? "Saving…" : "Save interaction"}
            </Button>
          </form>
        </Card>
      ) : null}

      {interactions.length === 0 ? (
        <EmptyState message="No interactions logged yet." />
      ) : (
        <ol className="space-y-3">
          {interactions.map((interaction) => (
            <li key={interaction.id}>
              <Card className="p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="info">{INTERACTION_LABELS[interaction.type]}</Badge>
                      <h3 className="font-medium text-text-primary">{interaction.subject}</h3>
                    </div>
                    <p className="mt-1 text-xs text-text-muted">
                      {formatDateTime(interaction.occurredAt)}
                      {interaction.participants.length > 0
                        ? ` · ${interaction.participants.join(", ")}`
                        : ""}
                    </p>
                  </div>
                  <DeleteButton
                    label="interaction"
                    onDelete={async () => {
                      if ((await send(`/api/interactions/${interaction.id}`, "DELETE")).ok) onChange();
                    }}
                  />
                </div>

                {interaction.summary ? (
                  <p className="prose-plain mt-3 text-sm text-text-secondary">{interaction.summary}</p>
                ) : null}

                {interaction.followUps.length > 0 ? (
                  <div className="mt-3">
                    <h4 className="text-xs font-medium uppercase tracking-wide text-text-muted">
                      Follow-ups
                    </h4>
                    <ul className="mt-1 list-inside list-disc text-sm text-text-secondary">
                      {interaction.followUps.map((followUp) => (
                        <li key={followUp.id} className={followUp.done ? "line-through" : undefined}>
                          {followUp.text}
                          {followUp.dueDate && !followUp.done ? ` (${dueLabel(followUp.dueDate, today)})` : ""}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {interaction.transcript ? (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-sm text-accent-text">Transcript</summary>
                    <p className="prose-plain mt-2 rounded-lg bg-bg-tertiary p-3 font-mono text-xs text-text-secondary">
                      {interaction.transcript}
                    </p>
                  </details>
                ) : null}
              </Card>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- contacts

function ContactsPanel({
  clientId,
  contacts,
  onChange,
}: {
  clientId: string;
  contacts: Contact[];
  onChange: () => void;
}) {
  const send = useSend();
  const canEdit = useCanEdit();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", title: "", email: "", phone: "", notes: "", isPrimary: false });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const result = await send(`/api/clients/${clientId}/contacts`, "POST", {
      name: form.name,
      title: form.title || undefined,
      email: form.email || undefined,
      phone: form.phone || undefined,
      notes: form.notes || undefined,
      isPrimary: form.isPrimary,
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error ?? "Could not add the contact");
      return;
    }
    setForm({ name: "", title: "", email: "", phone: "", notes: "", isPrimary: false });
    setOpen(false);
    onChange();
  }

  return (
    <div className="space-y-4">
      {canEdit ? (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setOpen((value) => !value)}>
            {open ? "Cancel" : "Add contact"}
          </Button>
        </div>
      ) : null}

      {open ? (
        <Card className="p-4 sm:p-6">
          <form onSubmit={submit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Name"
                required
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
              />
              <Input
                label="Title"
                value={form.title}
                onChange={(event) => setForm({ ...form, title: event.target.value })}
              />
              <Input
                label="Email"
                type="email"
                value={form.email}
                onChange={(event) => setForm({ ...form, email: event.target.value })}
              />
              <Input
                label="Phone"
                value={form.phone}
                onChange={(event) => setForm({ ...form, phone: event.target.value })}
              />
            </div>
            <Textarea
              label="Notes"
              rows={2}
              value={form.notes}
              onChange={(event) => setForm({ ...form, notes: event.target.value })}
            />
            <label className="flex items-center gap-2 text-sm text-text-secondary">
              <input
                type="checkbox"
                checked={form.isPrimary}
                onChange={(event) => setForm({ ...form, isPrimary: event.target.checked })}
                className="h-4 w-4 accent-[var(--accent)]"
              />
              Primary contact
            </label>
            {error ? <p className="text-sm text-error">{error}</p> : null}
            <Button type="submit" disabled={saving || !form.name.trim()}>
              {saving ? "Saving…" : "Add contact"}
            </Button>
          </form>
        </Card>
      ) : null}

      {contacts.length === 0 ? (
        <EmptyState message="No contacts yet." />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {contacts.map((contact) => (
            <Card key={contact.id} className="p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-medium text-text-primary">{contact.name}</h3>
                    {contact.isPrimary ? <Badge variant="default">Primary</Badge> : null}
                  </div>
                  {contact.title ? (
                    <p className="text-sm text-text-secondary">{contact.title}</p>
                  ) : null}
                </div>
                <DeleteButton
                  label="contact"
                  onDelete={async () => {
                    if ((await send(`/api/contacts/${contact.id}`, "DELETE")).ok) onChange();
                  }}
                />
              </div>
              <dl className="mt-3 space-y-1 text-sm">
                {contact.email ? (
                  <div className="flex gap-2">
                    <dt className="text-text-muted">Email</dt>
                    <dd>
                      <a href={`mailto:${contact.email}`} className="text-accent-text hover:underline">
                        {contact.email}
                      </a>
                    </dd>
                  </div>
                ) : null}
                {contact.phone ? (
                  <div className="flex gap-2">
                    <dt className="text-text-muted">Phone</dt>
                    <dd>
                      <a href={`tel:${contact.phone}`} className="text-accent-text hover:underline">
                        {contact.phone}
                      </a>
                    </dd>
                  </div>
                ) : null}
              </dl>
              {contact.notes ? (
                <p className="prose-plain mt-3 text-sm text-text-secondary">{contact.notes}</p>
              ) : null}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------- notes

function NotesPanel({
  clientId,
  notes,
  onChange,
}: {
  clientId: string;
  notes: Note[];
  onChange: () => void;
}) {
  const send = useSend();
  const canEdit = useCanEdit();
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const result = await send(`/api/clients/${clientId}/notes`, "POST", { body, pinned: false });
    setSaving(false);
    if (!result.ok) {
      setError(result.error ?? "Could not save the note");
      return;
    }
    setBody("");
    onChange();
  }

  return (
    <div className="space-y-4">
      {canEdit ? (
        <Card className="p-4 sm:p-6">
          <form onSubmit={submit} className="space-y-3">
            <Textarea
              label="New note"
              rows={4}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder="What should the next person to open this account know?"
            />
            {error ? <p className="text-sm text-error">{error}</p> : null}
            <Button type="submit" disabled={saving || !body.trim()}>
              {saving ? "Saving…" : "Add note"}
            </Button>
          </form>
        </Card>
      ) : null}

      {notes.length === 0 ? (
        <EmptyState message="No notes yet." />
      ) : (
        <ul className="space-y-3">
          {notes.map((note) => (
            <li key={note.id}>
              <Card className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs text-text-muted">
                    {formatDateTime(note.createdAt)}
                    {note.pinned ? " · pinned" : ""}
                  </p>
                  <DeleteButton
                    label="note"
                    onDelete={async () => {
                      if ((await send(`/api/notes/${note.id}`, "DELETE")).ok) onChange();
                    }}
                  />
                </div>
                <p className="prose-plain mt-2 text-sm text-text-secondary">{note.body}</p>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ shared

function EmptyState({ message }: { message: string }) {
  return (
    <Card className="p-10 text-center">
      <p className="text-text-secondary">{message}</p>
    </Card>
  );
}

function DeleteButton({ label, onDelete }: { label: string; onDelete: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  if (!useCanEdit()) return null;
  if (!confirming) {
    return (
      <Button size="sm" variant="ghost" onClick={() => setConfirming(true)} aria-label={`Delete ${label}`}>
        Delete
      </Button>
    );
  }
  return (
    <span className="flex gap-1">
      <Button size="sm" variant="destructive" onClick={onDelete}>
        Confirm
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
        Cancel
      </Button>
    </span>
  );
}

/** Accepts either newline- or comma-separated input, which is what people type. */
function splitLines(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}
