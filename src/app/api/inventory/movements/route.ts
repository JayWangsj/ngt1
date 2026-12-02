import { getLocale } from "@/lib/i18n-server";
import {
  getInventoryMovementPage,
  inventoryHistoryParameters,
} from "@/lib/inventory-history";
import { isSameOriginRequest } from "@/lib/request-source";
import { requireActor } from "@/lib/session";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!isSameOriginRequest(request))
    return Response.json(
      { error: "local_request_required" },
      { status: 403, headers },
    );
  const params = inventoryHistoryParameters(new URL(request.url).searchParams);
  if (!params)
    return Response.json(
      { error: "invalid_inventory_history_query" },
      { status: 400, headers },
    );
  try {
    await requireActor();
    return Response.json(
      await getInventoryMovementPage(
        params.period,
        params.page,
        await getLocale(),
      ),
      { headers },
    );
  } catch {
    return Response.json(
      { error: "inventory_history_unavailable" },
      { status: 500, headers },
    );
  }
}
