import { getCustomerDetail } from "@/lib/customer-detail";
import { isSameOriginRequest } from "@/lib/request-source";
import { requireActor } from "@/lib/session";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const headers = { "Cache-Control": "no-store" };
  if (!isSameOriginRequest(request))
    return Response.json(
      { error: "local_request_required" },
      { status: 403, headers },
    );
  await requireActor();
  try {
    const { id } = await params;
    const detail = await getCustomerDetail(id);
    return detail
      ? Response.json(detail, { headers })
      : Response.json(
          { error: "customer_unavailable" },
          { status: 404, headers },
        );
  } catch {
    return Response.json(
      { error: "customer_detail_unavailable" },
      { status: 500, headers },
    );
  }
}
