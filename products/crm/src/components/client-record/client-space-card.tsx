"use client";

import { ArrowUpRight, Download, Lock } from "lucide-react";
import { EmptyState } from "@brand/react/feedback";
import { buttonClass } from "@brand/react/controls";
import { RecordCard } from "@/components/record/parts";
import { Badge } from "@/components/ui";
import type { DocumentItem } from "./data";
import { fileHref } from "./documents-card";

/**
 * The company page's documents, while they live in Library (phase 2, the
 * `client_documents_in` setting): the client's space in Library first, then
 * what is still here beside it, which is the retired ones, the ones holding
 * what looks like a credential and any not moved yet (a confidential one added
 * since the last move, or one Library refused), and the moved ones, each
 * linking to its page there. New documents are saved in Library, so this card
 * takes no upload.
 */
export function ClientSpaceCard({ spaceUrl, items }: { spaceUrl: string | null; items: DocumentItem[] }) {
  // A retired one folds away, as on the documents card: it is history, not something to open.
  const here = items.filter((d) => !d.movedTo && d.status !== "retired");
  const retired = items.filter((d) => !d.movedTo && d.status === "retired");
  const moved = items.filter((d) => d.movedTo);
  return (
    <RecordCard
      id="documents"
      title="Documents"
      head={
        spaceUrl ? (
          <a href={spaceUrl} className={buttonClass({ size: "sm" })} rel="noopener">
            Open the client space
            <ArrowUpRight className="size-3.5" aria-hidden />
          </a>
        ) : undefined
      }
    >
      <div className="space-y-4 px-5 py-4">
        <p className="text-sm text-muted-foreground">
          {spaceUrl
            ? "This client's documents live in its client space in Vulpes Library. Save new ones there."
            : "This workspace keeps its client documents in Vulpes Library, which is not connected right now."}
        </p>
        {here.length > 0 ? (
          <section aria-label="Kept here">
            <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Kept here</h3>
            <ul className="divide-y divide-border/60">
              {here.map((d) => {
                const latest = d.versions[0];
                return (
                  <li key={d.id} className="flex items-center justify-between gap-3 py-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-sm">{d.title}</span>
                      {d.confidential ? (
                        <Badge tone="outline">
                          <Lock className="size-3" aria-hidden /> Confidential
                        </Badge>
                      ) : null}
                    </span>
                    {latest ? (
                      <a href={fileHref(latest.id)} className={buttonClass({ size: "xs", variant: "ghost" })} aria-label={`Download ${d.title}`}>
                        <Download className="size-3.5" aria-hidden />
                      </a>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
        {moved.length > 0 ? (
          <section aria-label="Moved to Vulpes">
            <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Moved to Vulpes</h3>
            <ul className="divide-y divide-border/60">
              {moved.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="truncate text-sm">{d.title}</span>
                  <a href={d.movedTo!} className="text-xs font-medium text-foreground underline underline-offset-2" rel="noopener">
                    Open in Vulpes
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {retired.length > 0 ? (
          <details>
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Retired ({retired.length})</summary>
            <ul className="mt-1.5 divide-y divide-border/60">
              {retired.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="truncate text-sm text-muted-foreground">{d.title}</span>
                  {d.versions[0] ? (
                    <a href={fileHref(d.versions[0].id)} className={buttonClass({ size: "xs", variant: "ghost" })} aria-label={`Download ${d.title}`}>
                      <Download className="size-3.5" aria-hidden />
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {here.length === 0 && moved.length === 0 ? <EmptyState bare headingLevel={3} title="Nothing kept here" hint="Every document of this client is in its space in Vulpes." /> : null}
      </div>
    </RecordCard>
  );
}
