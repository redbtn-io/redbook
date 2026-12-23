import { errorResponse, json, readJsonBody, refuseOwner, withOrg } from "@/lib/api";
import { validateInteraction, type InteractionInput } from "@/lib/crm";
import { createInteraction, getClient, listInteractions } from "@/lib/repository";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ clientId: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { clientId } = await params;
  return withOrg(request, async ({ membership, principal }) => {
    if (!(await getClient(membership, clientId))) return errorResponse(404, "Not Found");
    return json({ interactions: await listInteractions(membership, clientId) });
  });
}

export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { clientId } = await params;
  return withOrg(request, async ({ membership, principal }) => {
    if (!(await getClient(membership, clientId))) return errorResponse(404, "Not Found");
    const body = await readJsonBody(request);
    if (!body.ok) return errorResponse(400, body.error);
    const validated = validateInteraction(body.value);
    if (!validated.ok) return errorResponse(400, validated.error);
    for (const followUp of validated.value.followUps ?? []) {
      if (typeof followUp === "string") continue;
      const refused = await refuseOwner(membership, followUp.owner);
      if (refused) return refused;
    }
    const interaction = await createInteraction(
      membership,
      principal,
      clientId,
      validated.value as InteractionInput,
    );
    return json({ interaction }, 201);
  });
}
