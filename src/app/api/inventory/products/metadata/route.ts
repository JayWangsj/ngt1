import {
  getInventoryProductMetadata,
  inventoryProductParameters,
} from "@/lib/inventory-products";
import { isSameOriginRequest } from "@/lib/request-source";
import { requireActor } from "@/lib/session";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!isSameOriginRequest(request))
    return Response.json(
      { error: "local_request_required" },
      { status: 403, headers },
    );
  const search = new URL(request.url).searchParams;
  const input = inventoryProductParameters(search);
  if (!input)
    return Response.json(
      { error: "invalid_inventory_products_query" },
      { status: 400, headers },
    );
  try {
    await requireActor();
    return Response.json(await getInventoryProductMetadata(input.usage), {
      headers,
    });
  } catch {
    return Response.json(
      { error: "inventory_products_unavailable" },
      { status: 500, headers },
    );
  }
}
