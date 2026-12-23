import type { PageActionProps } from "@/components/pages/PageActions";
import { renderer } from "@/lib/config/env";
import { ExportPdfButton } from "./ExportPdfButton";

/** PDF creates a page beside this one. Markdown only needs a readable, saved doc. */
export function ExportPdfAction({ pageId, title, kind, canEdit, markdown }: PageActionProps & { markdown: boolean }) {
  const pdf = canEdit && kind !== "file" && renderer() !== null;
  if (!pdf && !markdown) return null;
  return <ExportPdfButton key={pageId} pageId={pageId} title={title} pdf={pdf} markdown={markdown} />;
}
