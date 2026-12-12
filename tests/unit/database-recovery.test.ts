import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import {
  withDatabaseWrite,
  assertDatabaseWritesAvailable,
} from "@/lib/database-recovery";
import { GET } from "@/app/api/runtime-health/route";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "ngt-recovery-"));
  roots.push(root);
  await mkdir(path.join(root, "state/runtime"), { recursive: true });
  vi.stubEnv("NGT_MANAGER_ROOT", root);
  return root;
}
it("holds an admission lease for the complete transaction, drains existing work, rejects new work", async () => {
  const root = await fixture();
  let finish!: () => void;
  const inside = vi.fn();
  const first = withDatabaseWrite(async () => {
    expect(await readdir(path.join(root, "state/runtime/writes"))).toHaveLength(
      1,
    );
    await writeFile(path.join(root, "state/runtime/recovery-gate.json"), "{}");
    await assertDatabaseWritesAvailable(); // already admitted transaction may finish
    await withDatabaseWrite(async () => inside());
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
  });
  await vi.waitFor(() => expect(inside).toHaveBeenCalledOnce());
  const second = vi.fn();
  await expect(withDatabaseWrite(second)).rejects.toThrow("ripristino");
  expect(second).not.toHaveBeenCalled();
  finish();
  await first;
  expect(await readdir(path.join(root, "state/runtime/writes"))).toHaveLength(
    0,
  );
});
it("removes a lease after uncertain failure and never retries the operation", async () => {
  const root = await fixture();
  const work = vi.fn(async () => {
    throw new Error("connection lost after commit");
  });
  await expect(withDatabaseWrite(work)).rejects.toThrow("connection lost");
  expect(work).toHaveBeenCalledOnce();
  expect(await readdir(path.join(root, "state/runtime/writes"))).toHaveLength(
    0,
  );
});
it("status reads need no database and reject stale identities and foreign origins", async () => {
  const root = await fixture();
  const request = (origin = "http://127.0.0.1:3000") =>
    new Request("http://127.0.0.1:3000/api/runtime-health", {
      headers: { origin },
    });
  const save = (name: string, value: unknown) =>
    writeFile(path.join(root, "state/runtime", name), JSON.stringify(value));
  await save("run-state.json", { runId: "new", phase: "running" });
  await save("health.json", {
    formatVersion: 1,
    runId: "old",
    status: "healthy",
    updatedAt: new Date().toISOString(),
  });
  expect((await (await GET(request())).json()).status).toBe("checking");
  await save("health.json", {
    formatVersion: 1,
    runId: "new",
    status: "healthy",
    updatedAt: new Date().toISOString(),
    errorCode: "postgresql://secret",
  });
  expect(await (await GET(request())).json()).toMatchObject({
    status: "healthy",
    errorCode: "none",
  });
  await save("recovery-gate.json", {
    formatVersion: 1,
    runId: "new",
    status: "recovering",
  });
  expect((await (await GET(request())).json()).status).toBe("recovering");
  expect((await GET(request("https://foreign.example"))).status).toBe(403);
});
