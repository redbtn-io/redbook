import { errorResponse, json, readJsonBody, refuseOwner, withOrg } from "@/lib/api";
import { getConfig } from "@/lib/config";
import { validateClient, type ClientInput } from "@/lib/crm";
import { filterClients } from "@/lib/pipeline";
import { createClient, listClients, summarizeClients } from "@/lib/repository";

export const dynamic = "force-dynamic";

/**
 * The caller's book, with per-client roll-ups for the list view. Narrowed by
 * `q`, `status`, `stage`, and `owner` (a member id, or `unassigned`) through
 * the same filter the page uses.
 */
export async function GET(request: Request): Promise<Response> {
  return withOrg(request, async ({ membership }) => {
    const [clients, summaries] = await Promise.all([
      listClients(membership),
      summarizeClients(membership),
    ]);
    const params = new URL(request.url).searchParams;
    const wanted = filterClients(clients, {
      query: params.get("q") ?? undefined,
      status: params.get("status") ?? undefined,
      stage: params.get("stage") ?? undefined,
      owner: params.get("owner") ?? undefined,
    });
    return json({
      clients: wanted.map((client) => ({
        ...client,
        stats: summaries.get(client.id) ?? {
          clientId: client.id,
          contactCount: 0,
          noteCount: 0,
          interactionCount: 0,
        },
      })),
    });
  });
}

export async function POST(request: Request): Promise<Response> {
  return withOrg(request, async ({ membership, principal }) => {
    const body = await readJsonBody(request);
    if (!body.ok) return errorResponse(400, body.error);
    const validated = validateClient(body.value, { stages: getConfig().pipeline.stages });
    if (!validated.ok) return errorResponse(400, validated.error);
    const refused = await refuseOwner(membership, validated.value.owner);
    if (refused) return refused;
    const client = await createClient(membership, principal, validated.value as ClientInput);
    return json({ client }, 201);
  });
}
