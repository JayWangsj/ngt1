import { randomUUID } from "node:crypto";
import { mkdir, writeFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { getStudioRuntimeInfo, runManagerCommand } from "@/lib/studio-update";
import { isSameOriginWriteRequest } from "@/lib/request-source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
let saving: Promise<string> | undefined;

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!isSameOriginWriteRequest(request))
    return Response.json(
      { error: "cross_origin_request_rejected" },
      { status: 403, headers },
    );
  const root = process.env.NGT_MANAGER_ROOT;
  if (!root)
    return Response.json(
      { error: "manager_unavailable" },
      { status: 503, headers },
    );
  const reader = request.body?.getReader();
  if (!reader)
    return Response.json(
      { error: "invalid_request" },
      { status: 400, headers },
    );
  let text = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (text.length + value.length > 256) {
      await reader.cancel();
      return Response.json(
        { error: "invalid_request" },
        { status: 400, headers },
      );
    }
    text += new TextDecoder().decode(value);
  }
  if (text.length > 256)
    return Response.json(
      { error: "invalid_request" },
      { status: 400, headers },
    );
  let body: { action?: string; reportId?: string };
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json(
      { error: "invalid_request" },
      { status: 400, headers },
    );
  }
  if (!body || (body.action !== "save" && body.action !== "reveal"))
    return Response.json(
      { error: "invalid_request" },
      { status: 400, headers },
    );
  if (
    body.action === "reveal" &&
    (typeof body.reportId !== "string" ||
      !/^NGTManager-diagnostics-\d{8}T\d{6}Z-[a-f0-9-]{36}\.txt$/i.test(
        body.reportId,
      ))
  )
    return Response.json(
      { error: "invalid_report_id" },
      { status: 400, headers },
    );
  try {
    if (body.action === "reveal") {
      await runManagerCommand(root, ["diagnose-reveal", body.reportId!]);
      return Response.json({ opened: true }, { headers });
    }
    saving ??= (async () => {
      const state = path.join(root, "state");
      const temporary = path.join(
        state,
        `diagnostic-runtime-${randomUUID()}.tmp`,
      );
      try {
        const info = await getStudioRuntimeInfo();
        await mkdir(state, { recursive: true });
        await writeFile(temporary, JSON.stringify(info), { flag: "wx" });
        await rename(temporary, path.join(state, "diagnostic-runtime.json"));
      } catch {
        /* The report marks an unavailable runtime snapshot. */
      } finally {
        await unlink(temporary).catch(() => undefined);
      }
      return runManagerCommand(root, ["diagnose-save", randomUUID()]);
    })().finally(() => {
      saving = undefined;
    });
    return Response.json(JSON.parse(await saving), { headers });
  } catch (cause) {
    const errorCode =
      cause instanceof Error && "attempt" in cause
        ? (cause as { attempt: { errorCode?: string } }).attempt.errorCode
        : "MANAGER_COMMAND_FAILED";
    return Response.json(
      {
        errorCode,
        error:
          body.action === "save"
            ? "diagnostic_export_failed"
            : "report_reveal_failed",
      },
      { status: 503, headers },
    );
  }
}
