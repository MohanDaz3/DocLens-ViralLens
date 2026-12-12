import { collectReadiness } from "../src/diagnostics/collect-readiness";

async function main(): Promise<void> {
  const report = await collectReadiness();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

main().catch(() => {
  process.stderr.write("Diagnostics could not be completed.\n");
  process.exit(1);
});
