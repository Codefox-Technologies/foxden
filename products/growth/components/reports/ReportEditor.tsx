import { PageBody, PageHead } from "@/components/shell/PageHead";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { draftOfReport, newDraft } from "@/lib/reports/builder";
import type { ReportRow } from "@/lib/reports/reports";
import { catalogue } from "@/lib/reports/view";
import { addReportAction, previewReportAction, updateReportAction } from "./actions";
import { Builder } from "./Builder";

/** The dataset only when this person may read it. */
export async function NewReport({ user, dataset }: { user: User; dataset: string }) {
  const all = await catalogue(getDb(), user);
  const first = all.find((d) => d.id === dataset && d.mayRead) ?? all.find((d) => d.mayRead) ?? all[0]!;
  return (
    <>
      <PageHead composition="record" back={{ href: "/results/reports", label: "Reports" }} title="New report" />
      <PageBody>
        <Builder catalogue={all} start={newDraft(first)} save={addReportAction} preview={previewReportAction} cancelHref="/results/reports" saveLabel="Save the report" />
      </PageBody>
    </>
  );
}

/** The save carries the version that was read. */
export async function EditReport({ user, report: r }: { user: User; report: ReportRow }) {
  return (
    <>
      <PageHead composition="record" back={{ href: `/results/reports/${r.id}`, label: r.name }} title={`Edit ${r.name}`} />
      <PageBody>
        <Builder catalogue={await catalogue(getDb(), user)} start={draftOfReport(r)} save={updateReportAction.bind(null, r.id, r.fingerprint)} preview={previewReportAction} cancelHref={`/results/reports/${r.id}`} saveLabel="Save the changes" />
      </PageBody>
    </>
  );
}
