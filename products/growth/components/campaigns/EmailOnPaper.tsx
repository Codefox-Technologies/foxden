import { SectionHead } from "@/packages/brand/react/Frame";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";

export function EmailOnPaper({ html, title, label, line, scale = 0.62 }: { html: string; title: string; label: string; line?: string; scale?: number }) {
  return (
    <section className="growth-email-paper" aria-label={label}>
      <SectionHead title={label} aside={line} />
      <div className="growth-email-paper-sheet">
        <PreviewFrame html={html} title={title} scale={scale} height={560} eager />
      </div>
    </section>
  );
}
