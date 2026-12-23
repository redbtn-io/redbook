"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Input, Label, Select, Textarea } from "@redbtn/redstyle";

import { useCanEdit, useSend } from "@/components/ActiveBook";
import { DueQueue, NudgeBadge, RestButton } from "@/components/DueQueue";
import { ownerOptions } from "@/components/FollowUps";
import { StageSelect } from "@/components/StageSelect";
import { CLIENT_STATUSES, type ClientStatus } from "@/lib/crm";
import type { ClientWithStats } from "@/lib/due-queue";
import { STATUS_LABELS, STATUS_VARIANTS, formatCurrency, formatDate, relativeDays } from "@/lib/format";
import { ownerLabel, type MemberOption } from "@/lib/members";
import {
  UNASSIGNED,
  filterClients,
  openPipelineTotal,
  sumMoney,
  type DueQueue as Queue,
  type PipelineConfig,
} from "@/lib/pipeline";

const EMPTY_FORM = {
  name: "",
  industry: "",
  website: "",
  status: "prospect" as ClientStatus,
  owner: "",
  expectedValue: "",
  expectedCloseDate: "",
  arr: "",
  renewalDate: "",
  summary: "",
};

/**
 * The dashboard: what is due, the pipeline by stage, and the client list.
 *
 * The book renders from props, never from a local copy: a stage moved here
 * changes the totals, the queue, and the nudge flags together, and only the
 * server knows all three.
 */
export function ClientsView({
  clients,
  queue,
  bookName,
  members,
  currentUserId,
  pipeline,
  today,
}: {
  clients: ClientWithStats[];
  queue: Queue;
  bookName?: string;
  members: MemberOption[];
  currentUserId: string;
  pipeline: PipelineConfig;
  today: string;
}) {
  const send = useSend();
  const canEdit = useCanEdit();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [ownerFilter, setOwnerFilter] = useState("all");
  const [stageFilter, setStageFilter] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const filtered = useMemo(
    () =>
      filterClients(clients, {
        query,
        status: statusFilter === "all" ? undefined : statusFilter,
        owner: ownerFilter === "all" ? undefined : ownerFilter,
        stage: stageFilter,
      }),
    [clients, query, statusFilter, ownerFilter, stageFilter],
  );
  const nudges = new Map(queue.nudges.map((nudge) => [nudge.clientId, nudge.nudge]));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    // Blank goes as blank, not as zero: the API reads an empty string as "not
    // given", and a client with no ARR is not a client paying nothing.
    const result = await send("/api/clients", "POST", { ...form, tags: [] });
    setSaving(false);
    if (!result.ok) {
      setError(result.error ?? "Could not create the client");
      return;
    }
    setForm(EMPTY_FORM);
    setCreating(false);
    router.refresh();
  }

  const totalArr = sumMoney(clients.map((client) => client.arr));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          {/* The book's name is the heading, not a prefix in the small print:
              several books carry identical starter clients and totals, so
              the name of the book on screen has to be unmistakable at a
              glance. */}
          <h1 className="text-2xl font-semibold text-text-primary [overflow-wrap:anywhere]">
            {bookName ?? "Clients"}
          </h1>
          <p className="mt-1 text-sm text-text-secondary">
            {bookName ? "Clients · " : ""}
            {clients.length} {clients.length === 1 ? "account" : "accounts"} · ARR {formatCurrency(totalArr)} ·
            Open pipeline {formatCurrency(openPipelineTotal(clients, pipeline))}
          </p>
        </div>
        {canEdit ? (
          <Button onClick={() => setCreating((open) => !open)}>
            {creating ? "Cancel" : "New client"}
          </Button>
        ) : null}
      </div>

      {creating ? (
        <Card className="p-4 sm:p-6">
          <form onSubmit={submit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Name"
                required
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="Acme Health"
              />
              <Input
                label="Industry"
                value={form.industry}
                onChange={(event) => setForm({ ...form, industry: event.target.value })}
                placeholder="Healthcare SaaS"
              />
              <Input
                label="Website"
                value={form.website}
                onChange={(event) => setForm({ ...form, website: event.target.value })}
                placeholder="https://example.com"
              />
              <div>
                <Label htmlFor="status">Status</Label>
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
                options={ownerOptions(members)}
              />
              <Input
                label="Expected value (USD)"
                type="number"
                min={0}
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
                min={0}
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
            </div>
            <Textarea
              label="Summary"
              rows={3}
              value={form.summary}
              onChange={(event) => setForm({ ...form, summary: event.target.value })}
              placeholder="What matters about this account?"
            />
            {error ? <p className="text-sm text-error">{error}</p> : null}
            <div className="flex gap-2">
              <Button type="submit" disabled={saving || !form.name.trim()}>
                {saving ? "Saving…" : "Create client"}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      <DueQueue
        queue={queue}
        currentUserId={currentUserId}
        members={members}
        pipeline={pipeline}
        today={today}
      />

      {/* Every stage with its count, in order, doubling as the stage filter. */}
      <div role="group" aria-label="Filter by stage" className="flex flex-wrap gap-2">
        {pipeline.stages.map((stage) => {
          const count = clients.filter((client) => client.pipelineStage === stage.key).length;
          const active = stageFilter === stage.key;
          return (
            <button
              key={stage.key}
              type="button"
              aria-pressed={active}
              onClick={() => setStageFilter(active ? undefined : stage.key)}
              className={`min-h-11 rounded-lg border px-3 text-sm transition-colors sm:min-h-9 ${
                active
                  ? "border-accent bg-bg-hover text-text-primary"
                  : "border-border text-text-secondary hover:bg-bg-hover"
              }`}
            >
              {stage.label} <span className="text-text-muted">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap gap-3">
        <div className="min-w-0 flex-1 basis-44">
          <Input
            placeholder="Search clients, industries, tags…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className="w-full sm:w-44">
          <Select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: "all", label: "All statuses" },
              ...CLIENT_STATUSES.map((status) => ({ value: status, label: STATUS_LABELS[status] })),
            ]}
          />
        </div>
        <div className="w-full sm:w-44">
          <Select
            aria-label="Filter by owner"
            value={ownerFilter}
            onChange={setOwnerFilter}
            options={[
              { value: "all", label: "All owners" },
              { value: UNASSIGNED, label: "Unassigned" },
              ...members.map((member) => ({ value: member.id, label: member.label })),
            ]}
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <Card className="p-10 text-center">
          <p className="text-text-secondary">
            {clients.length === 0 ? (canEdit ? "No clients yet. Create your first one." : "No clients yet.") : "No clients match that filter."}
          </p>
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((client) => {
            const nudge = nudges.get(client.id);
            return (
              <Card
                key={client.id}
                className="relative flex h-full flex-col p-4 transition-colors hover:border-border-hover hover:bg-bg-hover"
              >
                <div className="flex items-start justify-between gap-2">
                  <h2 className="min-w-0 font-semibold text-text-primary [overflow-wrap:anywhere]">
                    {/* The whole card opens the client; the controls below sit above this overlay. */}
                    <Link href={`/clients/${client.id}`} className="after:absolute after:inset-0">
                      {client.name}
                    </Link>
                  </h2>
                  <Badge variant={STATUS_VARIANTS[client.status]}>{STATUS_LABELS[client.status]}</Badge>
                </div>
                {client.industry ? (
                  <p className="mt-1 text-sm text-text-secondary">{client.industry}</p>
                ) : null}
                <dl className="mt-4 grid grid-cols-2 gap-2 text-sm">
                  <div>
                    <dt className="text-text-muted">ARR</dt>
                    <dd className="text-text-primary">{formatCurrency(client.arr)}</dd>
                  </div>
                  <div>
                    <dt className="text-text-muted">Renewal</dt>
                    <dd className="text-text-primary">{formatDate(client.renewalDate)}</dd>
                  </div>
                  <div>
                    <dt className="text-text-muted">Expected</dt>
                    <dd className="text-text-primary">{formatCurrency(client.expectedValue)}</dd>
                  </div>
                  <div>
                    <dt className="text-text-muted">Expected close</dt>
                    <dd className="text-text-primary">{formatDate(client.expectedCloseDate)}</dd>
                  </div>
                </dl>
                <p className="mt-4 text-xs text-text-muted">
                  {ownerLabel(members, client.owner, client.legacyOwner)} · {client.stats.contactCount}{" "}
                  contacts · {client.stats.noteCount} notes · {client.stats.interactionCount} interactions
                  {client.stats.lastInteractionAt
                    ? ` · last ${relativeDays(client.stats.lastInteractionAt)}`
                    : ""}
                </p>
                <div className="relative z-10 mt-auto flex flex-wrap items-center gap-2 pt-4">
                  <div className="w-36">
                    <StageSelect
                      clientId={client.id}
                      clientName={client.name}
                      stage={client.pipelineStage}
                      pipeline={pipeline}
                    />
                  </div>
                  {nudge ? <NudgeBadge nudge={nudge} /> : null}
                  {nudge === "final" ? (
                    <RestButton clientId={client.id} clientName={client.name} pipeline={pipeline} />
                  ) : null}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
