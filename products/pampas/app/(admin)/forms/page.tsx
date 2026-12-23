import type { Metadata } from "next";
import { HeadBand } from "@/packages/brand/react/Frame";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { aiReady } from "@/lib/ai/client";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { listForms } from "@/lib/forms/admin";
import { formActivity, SPARK_WEEKS } from "@/lib/forms/collection";
import { listTemplateGallery } from "@/lib/templates/registry";
import { FormsCollection, type FormRow } from "./FormsCollection";
import { NewFormDialog } from "./NewFormDialog";

export const metadata: Metadata = { title: "Forms" };

export const dynamic = "force-dynamic";

export default async function FormsPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  await requirePageUser("/forms");
  // "Start from a prompt" only when Admin's gateway would serve the `best` tier now, not merely when Admin is connected.
  const configured = await aiReady("best");
  const [formList, activity, templates, sp] = await Promise.all([listForms(), formActivity(), listTemplateGallery(), searchParams]);
  // `/forms?new=1` (the palette's New form) opens the dialog on arrival.
  const newForm = <NewFormDialog aiConfigured={configured} templates={templates} defaultOpen={sp.new === "1"} />;

  if (formList.length === 0) {
    return (
      <>
        <HeadBand>
          <PageHeader title="Forms" actions={newForm} />
        </HeadBand>
        <div className="px-[var(--fx-page-px)] pt-6 pb-14">
          <EmptyState
            fox="sniff"
            title="No forms yet"
            hint={configured ? "Start from a template, a prompt or a blank form." : "Start from a template or a blank form."}
            action={<NewFormDialog aiConfigured={configured} templates={templates} initialTab="template" triggerLabel="Choose a template" />}
          />
        </div>
      </>
    );
  }

  const rows: FormRow[] = formList.map((form) => {
    const seen = activity.get(form.id);
    const responded = seen?.lastResponseAt && seen.lastResponseAt > form.updatedAt ? seen.lastResponseAt : null;
    return {
      id: form.id,
      key: form.key,
      name: form.name,
      status: form.status,
      testMode: form.testMode,
      version: form.publishedVersionNumber,
      responses: form.responseCount,
      weeks: seen?.weeks ?? Array(SPARK_WEEKS).fill(0),
      last: responded ? { what: "Response", at: responded.toISOString() } : { what: "Edited", at: form.updatedAt.toISOString() },
      suspectedSpam: seen?.suspectedSpam ?? 0,
      drafts: seen?.drafts ?? 0,
      testResponses: seen?.testResponses ?? 0,
    };
  });

  return <FormsCollection rows={rows} newForm={newForm} />;
}
