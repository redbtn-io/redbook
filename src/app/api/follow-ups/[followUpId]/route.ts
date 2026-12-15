import { errorResponse, json, readJsonBody, refuseOwner, withOrg } from "@/lib/api";
import { validateFollowUp } from "@/lib/crm";
import { deleteFollowUp, getFollowUp, updateFollowUp } from "@/lib/repository";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ followUpId: string }> };

export async function PATCH(request: Request, { params }: Params): Promise<Response> {
  const { followUpId } = await params;
  return withOrg(request, async ({ membership }) => {
    const body = await readJsonBody(request);
    if (!body.ok) return errorResponse(400, body.error);
    const validated = validateFollowUp(body.value, { partial: true });
    if (!validated.ok) return errorResponse(400, validated.error);
    const current = await getFollowUp(membership, followUpId);
    if (!current) return errorResponse(404, "Not Found");
    const refused = await refuseOwner(membership, validated.value.owner, current.owner);
    if (refused) return refused;
    const followUp = await updateFollowUp(membership, followUpId, validated.value);
    if (!followUp) return errorResponse(404, "Not Found");
    return json({ followUp });
  });
}

export async function DELETE(request: Request, { params }: Params): Promise<Response> {
  const { followUpId } = await params;
  return withOrg(request, async ({ membership }) => {
    const removed = await deleteFollowUp(membership, followUpId);
    if (!removed) return errorResponse(404, "Not Found");
    return json({ deleted: true });
  });
}
