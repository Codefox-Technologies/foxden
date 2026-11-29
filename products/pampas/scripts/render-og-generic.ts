import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { renderOgImage } from "@/lib/og/render";

const output = join(process.cwd(), "app/assets/og-generic.png");

async function main(): Promise<void> {
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, await renderOgImage({
    title: "",
    theme: { presetId: "den", customCss: "" },
  }));
  console.log(`Rendered ${output}`);
}

void main();
