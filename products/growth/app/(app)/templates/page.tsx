import type { Metadata } from "next";
import { textParam } from "@codefox/shared/list/params.ts";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { designContext, personValues } from "@/lib/design/context";
import { renderDocument } from "@/lib/design/render";
import { STARTERS } from "@/lib/design/starters";
import { listTemplates } from "@/lib/design/templates";
import { createTemplateAction } from "./actions";
import { NewTemplate, StarterGallery } from "./NewTemplate";
import { TemplateCards } from "./TemplateCards";
import { PageHead } from "@/components/shell/PageHead";
import "@/components/campaigns/emails.css";

export const metadata: Metadata = { title: "Templates" };
export const dynamic = "force-dynamic";

export default async function TemplatesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const archived = textParam((await searchParams).show) === "archived";
  const db = getDb();
  const [templates, design] = await Promise.all([listTemplates(db, { archived }), designContext(db)]);
  const look = { ...design, values: personValues(user, design.company.name) };
  const thumbnail = (doc: unknown) => renderDocument(doc, look).html;
  const starters = STARTERS.map((s) => ({ id: s.id, name: s.name, description: s.description, html: thumbnail(s.document()) }));

  return (
    <>
      <PageHead
        title="Templates"
        description={archived ? "Templates taken out of use. Duplicate one to work from it again." : "Designs your team keeps, for a new email to start from."}
        actions={<NewTemplate action={createTemplateAction} starters={starters} />}
      />
      <div className="growth-body">
        <div className="growth-actions">
        <SegmentedLinks
          label="Show"
          value={archived ? "archived" : "live"}
          href={(v) => (v === "archived" ? "/templates?show=archived" : "/templates")}
          options={[
            { value: "live", label: "In use" },
            { value: "archived", label: "Archived" },
          ]}
        />
        </div>
        {templates.length === 0 ? (
          archived ? (
            <EmptyState headingLevel={2} title="No archived templates" hint="A template you archive is kept here. Duplicate it to work from it again." />
          ) : (
            <section className="growth-stack" aria-labelledby="growth-start-from">
              <EmptyState headingLevel={2} title="No templates yet" hint="Start from one of these, or from a blank email. The words in square brackets are where your own go." />
              <h2 id="growth-start-from" className="fx-sr-only">
                Start from
              </h2>
              <StarterGallery action={createTemplateAction} starters={starters} />
            </section>
          )
        ) : (
          <TemplateCards
            archived={archived}
            templates={templates.map((t) => ({ id: t.id, name: t.name, description: t.description, updatedAt: t.updatedAt.toISOString(), html: thumbnail(t.document) }))}
          />
        )}
      </div>
    </>
  );
}
