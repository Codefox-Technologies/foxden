import { cookies } from "next/headers";
import { requestMeta } from "@/lib/auth/cookies";
import { writeCsv } from "@/lib/io/csv";
import { attachment } from "@/lib/io/http";
import { openPublicLink, unlockCookieName, type PublicCell } from "@/lib/public/read";

function cell(c: PublicCell) {
  switch (c.kind) {
    case "text": return c.text;
    case "check": return c.on;
    case "chips": return c.chips.map((x) => x.label).join(", ");
    case "blank": return null;
  }
}

// Download only what the public reader projected, never a staff export.
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const unlock = (await cookies()).get(unlockCookieName)?.value;
  const q = new URL(req.url).searchParams.get("q") ?? undefined;
  const page = await openPublicLink(token, { csv: true, q }, { ...requestMeta(req), unlock });
  if (page.status !== "ok" || !page.allowCsv) return new Response("This download is unavailable.", { status: page.status === "rate_limited" ? 429 : 404 });
  if (page.csvTooLarge) return new Response("This view is too large to download. Try a narrower search.", { status: 413 });
  const body = writeCsv(page.columns.map((c) => c.name), page.rows.map((row) => row.cells.map(cell)));
  // Named after the view the reader is looking at, not "view.csv" for every link.
  const name = page.viewName.replace(/[\\/:*?"<>|\x00-\x1f]/g, " ").trim().slice(0, 100) || "view";
  return attachment(body, `${name}.csv`, "text/csv; charset=utf-8");
}
