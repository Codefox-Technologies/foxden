import { getTranslations } from "next-intl/server";
import { enumParam } from "@codefox/shared/list/params";
import { requireUser } from "@/lib/session";
import { CsvImportPage } from "@/components/csv-import";
import { NoteImportWizard } from "./import-wizard";

export async function generateMetadata() {
  return { title: (await getTranslations("timeline.import"))("metaTitle") };
}

/** The lists that link here, each the way back from it. */
const FROM = ["contacts", "deals"] as const;

/**
 * Notes have no list of their own: they live on each record's timeline, so the
 * import is reached from the Contacts and Opportunities headers and goes back
 * to whichever it came from.
 */
export default async function NotesImportPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  await requireUser();
  const from = enumParam((await searchParams).from, FROM) ?? "contacts";
  const [t, nav] = await Promise.all([getTranslations("timeline.import"), getTranslations("nav")]);
  return (
    <CsvImportPage backHref={`/${from}`} backLabel={nav(from)} title={t("title")} description={t("subtitle")}>
      <NoteImportWizard listHref={`/${from}`} listLabel={nav(from)} />
    </CsvImportPage>
  );
}
