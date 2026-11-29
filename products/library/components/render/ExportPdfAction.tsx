import type { PageActionProps } from "@/components/pages/PageActions";
import { renderer } from "@/lib/config/env";
import { ExportPdfButton } from "./ExportPdfButton";

/**
 * Export to PDF (design §10): the renderer makes a PDF of this page's version, saved beside it with
 * where it came from (lib/render/jobs.ts). Drawn for a doc or an artifact, to someone who may add pages
 * beside it, while the install has a renderer (`renderer()`); nothing otherwise.
 */
export function ExportPdfAction(props: PageActionProps) {
  return <ExportPdfControl {...props} on={renderer() !== null} />;
}

/** The decision, apart from the environment, so a test can draw both sides of it. */
export function ExportPdfControl({ pageId, title, kind, canEdit, on }: PageActionProps & { on: boolean }) {
  if (!on || !canEdit || kind === "file") return null;
  // On a phone its button folds into the page's "More actions" (PageActions.tsx).
  return (
    <span className="lib-phone-fold">
      <ExportPdfButton pageId={pageId} title={title} />
    </span>
  );
}
