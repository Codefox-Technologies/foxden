"use client";

import type { ReactNode } from "react";
import { Download, Lock } from "lucide-react";
import { buttonClass } from "@brand/react/controls";
import { AppAction, AppRecord } from "@brand/react/OtherApp";
import { RecordCard } from "@/components/record/parts";
import { Badge } from "@/components/ui";
import type { DocumentItem } from "./data";
import { fileHref } from "./documents-card";

/**
 * A client's documents while they live in Library: what is in the client's space first (`inSpace`), then
 * what is still here (retired, holding what looks like a credential, or not moved yet), then the moved
 * ones. New documents are saved in Library, so this card takes no upload.
 */
export function ClientSpaceCard({ spaceUrl, items, inSpace, canMove = false }: { spaceUrl: string | null; items: DocumentItem[]; inSpace: ReactNode; canMove?: boolean }) {
  // A retired one folds away: it is history, not something to open.
  const here = items.filter((d) => !d.movedTo && d.status !== "retired");
  const retired = items.filter((d) => !d.movedTo && d.status === "retired");
  const moved = items.filter((d) => d.movedTo);
  return (
    <RecordCard
      id="documents"
      title="Documents"
      head={
        spaceUrl ? (
          <AppAction app="library" size="sm" href={spaceUrl} target="_self">
            Open the client space
          </AppAction>
        ) : undefined
      }
    >
      <div className="space-y-4 px-5 py-4">
        <p className="text-sm text-muted-foreground">
          {spaceUrl
            ? "This client's documents live in its client space in Documents. Save new ones there."
            : "This workspace keeps its client documents in the Documents app, which is not connected right now."}
        </p>
        {inSpace}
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
            {canMove ? (
              <p className="mt-2 text-xs text-muted-foreground">
                Still readable here.{" "}
                <a href="/settings/integrations#client-documents" className="font-medium text-foreground underline underline-offset-2">
                  Move documents to Vulpes
                </a>{" "}
                takes the ones that may leave; retired ones, and ones holding what looks like a credential, stay.
              </p>
            ) : null}
          </section>
        ) : null}
        {moved.length > 0 ? (
          <section aria-label="Moved to Documents">
            <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Moved to Documents</h3>
            <ul className="divide-y divide-border/60">
              {moved.map((d) => (
                <li key={d.id} className="py-2">
                  <AppRecord app="library" size="sm" place={false} name={d.title} href={d.movedTo} target="_self" />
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
      </div>
    </RecordCard>
  );
}
