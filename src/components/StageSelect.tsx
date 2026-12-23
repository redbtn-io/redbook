"use client";

import { useOptimistic, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Select } from "@redbtn/redstyle";

import { useCanEdit, useSend } from "@/components/ActiveBook";
import { stageLabel, type PipelineConfig } from "@/lib/pipeline";

/**
 * Move a client to another stage, from wherever it is shown. The choice
 * appears at once and falls back to the real stage if the server refuses.
 */
export function StageSelect({
  clientId,
  clientName,
  stage,
  pipeline,
}: {
  clientId: string;
  clientName: string;
  stage: string;
  pipeline: PipelineConfig;
}) {
  const send = useSend();
  const router = useRouter();
  const [shown, setShown] = useOptimistic(stage);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const canEdit = useCanEdit();

  function move(next: string) {
    setError(undefined);
    startTransition(async () => {
      setShown(next);
      const result = await send(`/api/clients/${clientId}`, "PATCH", { pipelineStage: next });
      startTransition(() => {
        if (result.ok) router.refresh();
        else setError(result.error);
      });
    });
  }

  if (!canEdit) return <>{stageLabel(pipeline, stage)}</>;

  // A stage dropped from config is still where this client is, so it stays
  // visible in its own picker instead of showing as some other stage.
  const known = pipeline.stages.some((entry) => entry.key === shown);
  const stages = known
    ? pipeline.stages
    : [{ key: shown, label: stageLabel(pipeline, shown) }, ...pipeline.stages];

  return (
    <Select
      size="sm"
      aria-label={`Stage for ${clientName}`}
      className="min-h-11 sm:min-h-0"
      value={shown}
      onChange={move}
      disabled={pending}
      error={error}
      options={stages.map((entry) => ({ value: entry.key, label: entry.label }))}
    />
  );
}
