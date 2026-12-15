import { errorResponse, json, readJsonBody, refuseOwner, withOrg } from "@/lib/api";
import { validateFollowUp, type FollowUpInput } from "@/lib/crm";
import { createFollowUp, getClient, listFollowUps } from "@/lib/repository";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ clientId: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { clientId } = await params;
  return withOrg(request, async ({ membership }) => {
    if (!(await getClient(membership, clientId))) return errorResponse(404, "Not Found");
    return json({ followUps: await listFollowUps(membership, clientId) });
  });
}

export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { clientId } = await params;
  return withOrg(request, async ({ membership, principal }) => {
    if (!(await getClient(membership, clientId))) return errorResponse(404, "Not Found");
    const body = await readJsonBody(request);
    if (!body.ok) return errorResponse(400, body.error);
    const validated = validateFollowUp(body.value);
    if (!validated.ok) return errorResponse(400, validated.error);
    const refused = await refuseOwner(membership, validated.value.owner);
    if (refused) return refused;
    const followUp = await createFollowUp(
      membership,
      principal,
      clientId,
      validated.value as FollowUpInput,
    );
    return json({ followUp }, 201);
  });
}
