import { getLocale } from "@/lib/i18n-server";
import {
  getRetailHistoryPage,
  retailHistoryParameters,
} from "@/lib/retail-history";
import { isSameOriginRequest } from "@/lib/request-source";
import { requireActor } from "@/lib/session";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!isSameOriginRequest(request))
    return Response.json(
      { error: "local_request_required" },
      { status: 403, headers },
    );
  const params = retailHistoryParameters(new URL(request.url).searchParams);
  if (!params)
    return Response.json(
      { error: "invalid_retail_history_query" },
      { status: 400, headers },
    );
  try {
    await requireActor();
    return Response.json(
      await getRetailHistoryPage(params.period, params.page, await getLocale()),
      { headers },
    );
  } catch {
    return Response.json(
      { error: "retail_history_unavailable" },
      { status: 500, headers },
    );
  }
}
