import { SettingsPage } from "@/components/config/SettingsPage";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageActor } from "@/lib/auth/page";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { listTemplateVersions, previewCandidates } from "@/lib/cfg/documents";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { getTemplate, getTemplateVersion } from "@/lib/documents/templates";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { ArchiveTemplateButton, TemplateEditor } from "../TemplateEditor";
import { Alert } from "@/packages/brand/react/Notice";
import { EmptyState } from "@/packages/brand/react/feedback";

export const dynamic = "force-dynamic";
export const metadata = { title: "Document" };

const STARTER = `<h1>{{record.title}}</h1>
<p>{{record.display_id}} · {{record.stage}} · {{rendered_on}}</p>
<table>
  <tr><th>Board</th><td>{{record.board}}</td></tr>
</table>`;

export default async function DocumentTemplatePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor("/settings/documents");
  const { id } = await params;
  const vParam = Number((await searchParams).v);
  const manage = capabilitiesOf(actor).has("config.approve");
  const data = await withReadSnapshot(async (tx) => {
    const { template, current } = await getTemplate(tx, actor, id);
    const shown = Number.isInteger(vParam) && vParam > 0 ? await getTemplateVersion(tx, actor, template.id, vParam) : current;
    return {
      template, shown, versions: await listTemplateVersions(tx, actor, template.id),
      records: manage ? await previewCandidates(tx, actor, template.id) : [],
    };
  }).catch((e) => { if (isDomainError(e) && e.code === "not_found") return null; throw e; });
  if (!data) notFound();
  const { template, shown, versions, records } = data;
  return (
    <SettingsPage className="sx-cfg" back={{ href: "/settings/documents", label: "Document templates" }} title={template.name}
        description={`${template.key} · for ${template.objectTypeKey} records${template.currentVersion ? ` · version ${template.currentVersion} is live` : " · not published yet"}${template.archivedAt ? " · archived" : ""}`}
        actions={manage ? <ArchiveTemplateButton templateId={template.id} archived={!!template.archivedAt} /> : undefined}>
      {shown && shown.version !== template.currentVersion && <Alert tone="info" role="note" live="off">Showing version {shown.version}. Publishing makes it the newest version again.</Alert>}
      {manage ? (
        <TemplateEditor templateId={template.id} body={shown?.body ?? STARTER} css={shown?.css ?? ""} archived={!!template.archivedAt}
          page={shown?.page ?? { format: "A4", landscape: false, margin: "15mm", pageNumbers: true }} records={records} />
      ) : shown ? <pre className="wl-mono" style={{ whiteSpace: "pre-wrap" }}>{shown.body}</pre> : <p className="wl-muted">Not published yet.</p>}
      <section aria-label="Versions" className="sx-pane">
        <header className="sx-pane-head"><h2 className="sx-pane-title">Versions</h2><span className="sx-pane-count">{versions.length}</span></header>
        {versions.length === 0 ? <EmptyState bare headingLevel={3} title="No versions yet" hint="Publishing makes version 1." /> : (
          <ul className="sx-rows">
            {versions.map((v) => (
              <li key={v.version} className="sx-row" aria-current={shown?.version === v.version ? "true" : undefined}>
                <span className="sx-row-main">
                  <Link href={`/settings/documents/${template.id}?v=${v.version}`} className="sx-row-title sx-row-link">Version {v.version}</Link>
                  <span className="sx-row-meta">{v.createdBy} · <LocalTime at={v.createdAt} zone={false} /> · <span className="wl-mono">{v.sourceSha256.slice(0, 12)}</span></span>
                </span>
                <span className="sx-row-side">{v.version === template.currentVersion && <span className="sx-pill" data-colour="moss">Live</span>}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </SettingsPage>
  );
}
