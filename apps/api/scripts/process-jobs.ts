import { connectToDatabase, disconnectFromDatabase } from "../src/config/database";
import { DatabaseConnectionError } from "../src/config/database-error";
import { runProductionTick } from "../src/modules/processing/processing.runtime";

const silent = { info() {}, error() {} };

async function main(): Promise<void> {
  await connectToDatabase(undefined, silent);
  process.stdout.write("Document processing worker started. Jobs continue while this process is running.\n");
  let stopped = false;
  const stop = () => {
    stopped = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  while (!stopped) {
    try {
      const result = await runProductionTick();
      if (!result.claimed) await sleep(2_000);
    } catch (error: unknown) {
      const name = error instanceof Error ? error.name : "Error";
      process.stderr.write(`Processing tick failed (${name}).\n`);
      await sleep(5_000);
    }
  }
  await disconnectFromDatabase(undefined, silent);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error: unknown) => {
  if (error instanceof DatabaseConnectionError) {
    process.stderr.write(`Processing worker failed (${error.failure.category}, ${error.failure.code ?? "none"}).\n`);
  } else {
    process.stderr.write(`Processing worker failed (${error instanceof Error ? error.name : "Error"}).\n`);
  }
  process.exitCode = 1;
});
