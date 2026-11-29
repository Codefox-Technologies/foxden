import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ArrowLeft, Kanban } from "lucide-react";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { listUsers } from "@/modules/auth/service";
import { listContacts } from "@/modules/contacts/repository";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { getSettings } from "@/modules/settings/registry";
import { RecordHeader } from "@/components/record/parts";
import { NewDealForm } from "./new-deal-form";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";
export const metadata = { title: "New opportunity" };

export default async function NewDealPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const t = await getTranslations("deals");
  const params = await searchParams;
  const [pipelines, contacts, users, settings, dealFields] = await Promise.all([
    listPipelinesWithStages(db),
    // By name, not by whatever `listContacts` defaults to: the reader scans
    // this select alphabetically. The count comes back with the rows anyway,
    // so the form can say when it is only showing the first 500.
    listContacts(db, { limit: 500, sort: "name", dir: "asc" }),
    listUsers(db),
    getSettings(db),
    activeCustomFields(db, "deal"),
  ]);

  // The opportunity page's layout, for one that does not exist yet: the way
  // back, the header on its accent band (Opportunities' board mark where the
  // company's logo will go), then the form as a card. One form is narrower
  // than a record, so the column is too.
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      {/* A form for a record not made yet: a workspace, its head on the wash. */}
      <HeadBand composition="workspace">
        <Link href="/deals" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-accent-700">
          <ArrowLeft size={14} aria-hidden />
          {t("detail.breadcrumb")}
        </Link>
        <RecordHeader
          kind="newDeal"
          face={
            <span className="grid size-[5.5rem] place-items-center rounded-[1.25rem] border border-border bg-[var(--fx-surface)] text-[var(--fx-accent-ink)] shadow-[0_0_0_4px_var(--fx-surface)]">
              <Kanban size={34} strokeWidth={1.75} aria-hidden />
            </span>
          }
          title={t("new.title")}
          subtitle={t("new.subtitle")}
        />
      </HeadBand>
      <NewDealForm
        defaultOwnerId={user.id}
        customFields={dealFields}
        rules={settings.requiredFields}
        pipelines={pipelines.map((p) => ({
          id: p.id,
          name: `${p.brandName} · ${p.name}`,
          stages: p.stages
            .filter((s) => !s.isWon && !s.isLost)
            .map((s) => ({ id: s.id, name: s.name })),
        }))}
        contacts={contacts.rows.map((r) => ({
          id: r.contact.id,
          label:
            `${r.contact.firstName} ${r.contact.lastName}`.trim() +
            (r.companyName ? `, ${r.companyName}` : ""),
        }))}
        contactsTotal={contacts.total}
        users={users.filter((u) => !u.disabledAt && u.kind === "person").map((u) => ({ id: u.id, name: u.name }))}
        hidden={settings.hiddenFields}
        currencies={settings.currencies}
        defaultCurrency={settings.defaultCurrency}
        defaultContactId={typeof params.contact === "string" ? params.contact : undefined}
      />
    </div>
  );
}
