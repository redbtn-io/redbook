"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Card } from "@redbtn/redstyle";

import { useCanEdit, useSend } from "@/components/ActiveBook";
import { DoneCheckbox, DueBadge } from "@/components/FollowUps";
import { ownerLabel, type MemberOption } from "@/lib/members";
import {
  NUDGE_LABELS,
  queueForMember,
  stageLabel,
  type DueNudge,
  type DueQueue as Queue,
  type Nudge,
  type PipelineConfig,
} from "@/lib/pipeline";

export function NudgeBadge({ nudge }: { nudge: Nudge }) {
  return <Badge variant={nudge === "final" ? "error" : "warning"}>{NUDGE_LABELS[nudge]}</Badge>;
}

/** Past the final window, one click rests the lead. */
export function RestButton({
  clientId,
  clientName,
  pipeline,
}: {
  clientId: string;
  clientName: string;
  pipeline: PipelineConfig;
}) {
  const send = useSend();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const canEdit = useCanEdit();
  const label = `Move to ${stageLabel(pipeline, pipeline.restingStage)}`;

  function rest() {
    setError(undefined);
    startTransition(async () => {
      const result = await send(`/api/clients/${clientId}`, "PATCH", {
        pipelineStage: pipeline.restingStage,
      });
      startTransition(() => {
        if (result.ok) router.refresh();
        else setError(result.error);
      });
    });
  }

  if (!canEdit) return null;
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        onClick={rest}
        disabled={pending}
        aria-label={`${label}: ${clientName}`}
      >
        {pending ? "Moving…" : label}
      </Button>
      {error ? <span className="text-xs text-error">{error}</span> : null}
    </span>
  );
}

function NudgeRow({
  nudge,
  pipeline,
  members,
}: {
  nudge: DueNudge;
  pipeline: PipelineConfig;
  members: MemberOption[];
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-52">
        <Link
          href={`/clients/${nudge.clientId}`}
          className="text-sm text-text-primary hover:underline [overflow-wrap:anywhere]"
        >
          {nudge.clientName}
        </Link>
        <p className="mt-1 text-xs text-text-muted">
          {stageLabel(pipeline, nudge.stage)} · {nudge.days} days since last touch ·{" "}
          {ownerLabel(members, nudge.owner)}
        </p>
      </div>
      <NudgeBadge nudge={nudge.nudge} />
      {nudge.nudge === "final" ? (
        <RestButton clientId={nudge.clientId} clientName={nudge.clientName} pipeline={pipeline} />
      ) : null}
    </li>
  );
}

/** Open follow-ups and quiet leads: the signed-in member's first, the org's one tap away. */
export function DueQueue({
  queue,
  currentUserId,
  members,
  pipeline,
  today,
}: {
  queue: Queue;
  currentUserId: string;
  members: MemberOption[];
  pipeline: PipelineConfig;
  today: string;
}) {
  const [scope, setScope] = useState<"mine" | "everyone">("mine");
  const mine = queueForMember(queue, currentUserId);
  const shown = scope === "mine" ? mine : queue;
  const size = (part: Queue) => part.followUps.length + part.nudges.length;

  return (
    <Card className="p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-text-primary">Due</h2>
        <div role="group" aria-label="Whose follow-ups" className="flex gap-1">
          {(["mine", "everyone"] as const).map((option) => (
            <Button
              key={option}
              size="sm"
              variant={scope === option ? "outline" : "ghost"}
              aria-pressed={scope === option}
              onClick={() => setScope(option)}
            >
              {option === "mine" ? `Mine (${size(mine)})` : `Everyone (${size(queue)})`}
            </Button>
          ))}
        </div>
      </div>

      {size(shown) === 0 ? (
        <p className="mt-2 text-sm text-text-secondary">Nothing due.</p>
      ) : null}

      {shown.followUps.length > 0 ? (
        <ul className="mt-2 divide-y divide-border">
          {shown.followUps.map((followUp) => (
            <li key={followUp.id} className="flex items-start gap-3 py-3">
              <span className="pt-0.5">
                <DoneCheckbox id={followUp.id} text={followUp.text} done={false} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm text-text-primary [overflow-wrap:anywhere]">{followUp.text}</p>
                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted">
                  <DueBadge dueDate={followUp.dueDate} today={today} />
                  <Link
                    href={`/clients/${followUp.clientId}`}
                    className="text-accent-text hover:underline [overflow-wrap:anywhere]"
                  >
                    {followUp.clientName}
                  </Link>
                  {scope === "everyone" ? <span>{ownerLabel(members, followUp.owner)}</span> : null}
                  {followUp.nudge ? <NudgeBadge nudge={followUp.nudge} /> : null}
                </p>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {shown.nudges.length > 0 ? (
        <>
          <h3 className="mt-4 text-xs font-medium uppercase tracking-wide text-text-muted">
            Leads gone quiet
          </h3>
          <ul className="divide-y divide-border">
            {shown.nudges.map((nudge) => (
              <NudgeRow key={nudge.clientId} nudge={nudge} pipeline={pipeline} members={members} />
            ))}
          </ul>
        </>
      ) : null}
    </Card>
  );
}
