import { getLocale } from "@/lib/i18n-server";
import { getRetailSaleDetail } from "@/lib/retail-history";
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
  try {
    await requireActor();
    const sale = await getRetailSaleDetail(
      (await params).id,
      await getLocale(),
    );
    return sale
      ? Response.json({ sale }, { headers })
      : Response.json(
          { error: "retail_sale_not_found" },
          { status: 404, headers },
        );
  } catch {
    return Response.json(
      { error: "retail_sale_unavailable" },
      { status: 500, headers },
    );
  }
}
