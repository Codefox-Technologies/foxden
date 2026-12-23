import { READ_WHOLE_BYTES } from "./provider";

/** Its headers and the parts a read needs, never its attachments, for a message over `READ_WHOLE_BYTES`. */

export const REPORT_PARTS: ReadonlySet<string> = new Set(["message/delivery-status", "message/global-delivery-status", "message/feedback-report", "text/rfc822-headers"]);

const DROPPED = new Set(["content-type", "content-transfer-encoding", "mime-version"]);
const BOUNDARY = "outreach-read-part";
const oneLine = (value: string) => value.replace(/\r?\n[ \t]*/g, " ");

export function sourceFromParts(headers: ReadonlyArray<{ name: string; value: string }>, parts: ReadonlyArray<{ type: string; text: string }>): string {
  const kept = headers.filter((h) => !DROPPED.has(h.name.toLowerCase())).map((h) => `${h.name}: ${oneLine(h.value)}`);
  const body = (p: { type: string; text: string }) => [`Content-Type: ${p.type}; charset=utf-8`, "Content-Transfer-Encoding: 8bit", "", p.text.slice(0, READ_WHOLE_BYTES)];
  if (parts.length <= 1) return [...kept, "MIME-Version: 1.0", ...body(parts[0] ?? { type: "text/plain", text: "" }), ""].join("\r\n");
  const top = oneLine(headers.find((h) => h.name.toLowerCase() === "content-type")?.value ?? "");
  const report = /^multipart\/report/i.test(top) ? (/report-type="?([\w-]+)"?/i.exec(top)?.[1] ?? "delivery-status") : null;
  const type = report ? `multipart/report; report-type=${report}` : "multipart/mixed";
  return [...kept, "MIME-Version: 1.0", `Content-Type: ${type}; boundary="${BOUNDARY}"`, "", ...parts.flatMap((p) => [`--${BOUNDARY}`, ...body(p)]), `--${BOUNDARY}--`, ""].join("\r\n");
}
