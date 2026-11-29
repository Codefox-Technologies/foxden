import { checkProvider, formatPreflight } from "@/lib/ai/preflight";

// Prints a content-free preflight of the configured assistance provider. The
// credential is read from the environment and never written to the terminal.
const report = await checkProvider();
console.log(formatPreflight(report));
if (!report.configured || !report.probes.every((probe) => probe.ok)) process.exitCode = 1;
