// Independent confirmation when the resident database launcher stops reporting.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { probeDatabase, connectionCode } from "./database-health.mjs";
const { Client } = createRequire(import.meta.url)("pg");
try {
  const env = await readFile(process.env.NGT_ENV_FILE, "utf8");
  const connection = /^DATABASE_URL="([^"\r\n]+)"$/m.exec(env)?.[1];
  if (!URL.canParse(connection ?? ""))
    throw Object.assign(new Error("invalid database configuration"), {
      code: "DATABASE_CONFIGURATION_INVALID",
    });
  const url = new URL(connection ?? "");
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.hostname !== "127.0.0.1" ||
    url.port !== process.env.NGT_DB_PORT ||
    url.pathname !== "/ngt"
  )
    throw Object.assign(new Error("invalid database configuration"), {
      code: "DATABASE_CONFIGURATION_INVALID",
    });
  console.log(JSON.stringify(await probeDatabase(Client, connection)));
} catch (error) {
  console.log(
    JSON.stringify({
      ok: false,
      retryable: false,
      errorCode: connectionCode(error),
    }),
  );
}
