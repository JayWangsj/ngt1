import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { access, mkdir, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { BusinessError } from "./domain";

const admitted = new AsyncLocalStorage<boolean>();
export const recoveryMessage =
  "Connessione al database in ripristino. Nessun nuovo invio è stato eseguito. Riprova dopo il ripristino.";

export async function assertDatabaseWritesAvailable() {
  const root = process.env.NGT_MANAGER_ROOT;
  if (!root || admitted.getStore()) return;
  try {
    await access(path.join(root, "state/runtime/recovery-gate.json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new BusinessError(recoveryMessage);
  }
  throw new BusinessError(recoveryMessage);
}

export async function withDatabaseWrite<T>(
  work: () => PromiseLike<T>,
): Promise<T> {
  const root = process.env.NGT_MANAGER_ROOT;
  if (!root || admitted.getStore()) return await work();
  await assertDatabaseWritesAvailable();
  const directory = path.join(root, "state/runtime/writes");
  await mkdir(directory, { recursive: true });
  const lease = path.join(directory, `${process.pid}-${randomUUID()}.json`);
  await writeFile(
    lease,
    JSON.stringify({
      pid: process.pid,
      runId: process.env.NGT_RUNTIME_RUN_ID,
      startedAt: new Date().toISOString(),
    }),
    { flag: "wx" },
  );
  try {
    // Close the admission race with a recovery fence created after the first check.
    await assertDatabaseWritesAvailable();
    return await admitted.run(true, work);
  } finally {
    await unlink(lease).catch(() => undefined);
  }
}
