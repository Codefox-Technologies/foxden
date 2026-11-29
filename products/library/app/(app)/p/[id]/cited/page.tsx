import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { versions } from "@/lib/db/schema";
import { deliveredDoc } from "@/lib/outsiders/render";
import { breadcrumbs, getPage } from "@/lib/pages/queries";
import { CitedBody } from "@/components/ask/CitedBody";
import { LocalTime } from "@/components/LocalTime";
import { PageHeader } from "@/packages/brand/react/feedback";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs, pageCrumbs } from "@/components/shell/Crumbs";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ v?: string; quote?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const user = await requirePageUser();
  const page = await getPage(getDb(), viewerOf(user), (await params).id);
  return { title: page ? `${page.title}, as cited` : "Not found" };
}

/**
 * GET /p/<id>/cited?v=<n>&quote=<words>: a doc's version as an answer from Ask cited it (design §13.2), read only,
 * with the quoted words marked (components/ask/CitedBody.tsx). For whoever can read the page, as its history is;
 * missing and unreadable are one 404 (§7.5). A file or an artifact opens at that version on its own page. A purged
 * version says so and shows nothing of it.
 */
export default async function CitedPage({ params, searchParams }: Props) {
  const user = await requirePageUser();
  const id = (await params).id;
  const query = await searchParams;
  const page = await getPage(getDb(), viewerOf(user), id);
  if (!page) notFound();
  const raw = textParam(query.v);
  const number = raw && /^\d{1,9}$/.test(raw) ? Number(raw) : null;
  if (number === null) redirect(`/p/${page.id}`);
  if (page.kind !== "doc") redirect(`/p/${page.id}?v=${number}`);
  const [v] = await getDb()
    .select({ markdown: versions.markdown, purgedAt: versions.purgedAt, createdAt: versions.createdAt })
    .from(versions)
    .where(and(eq(versions.pageId, page.id), eq(versions.number, number)));
  if (!v) notFound();
  const quote = (textParam(query.quote) ?? "").slice(0, 500);
  return (
    <div className="lib-page lib-reading">
      <Crumbs items={pageCrumbs(page, await breadcrumbs(getDb(), page), [{ label: "Cited" }])} />
      <PageBand>
        <PageHeader
          title={page.title}
          description={
            <>
              Version {number}, from <LocalTime at={v.createdAt} />, as an answer from Ask cited it.
            </>
          }
        />
      </PageBand>
      {v.purgedAt || v.markdown === null ? (
        <p className="lib-banner">This version was purged, so there is nothing in it to show.</p>
      ) : (
        <CitedBody doc={deliveredDoc(v.markdown, (hash) => `/api/pages/${page.id}/images/${hash}`)} quote={quote} />
      )}
    </div>
  );
}
