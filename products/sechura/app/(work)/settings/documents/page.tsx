import { typeLabels } from "@/lib/changesets/model";
import { SettingsPage } from "@/components/config/SettingsPage";
import { ICON } from "@/components/ui/icons";
import Link from "next/link";
import { requirePageActor } from "@/lib/auth/page";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { describeConfiguration } from "@/lib/changesets/proposals";
import { withReadSnapshot } from "@/lib/db/tx";
import { listTemplates } from "@/lib/documents/templates";
import { EmptyState } from "@/packages/brand/react/feedback";
import { EmailTemplates } from "./EmailTemplates";
import { NewTemplateForm } from "./TemplateEditor";
import { FileText } from "lucide-react";

export const dynamic = "force-dynamic";
export const metadata = { title: "Documents and emails" };

/** Admins manage these; everyone sees those of the record types they can see. */
export default async function DocumentTemplatesPage() {
  const actor = await requirePageActor("/settings/documents");
  const manage = capabilitiesOf(actor).has("config.approve");
  const templates = await withReadSnapshot((tx) => listTemplates(tx, actor, { includeArchived: manage }));
  const model = manage ? (await describeConfiguration(actor)).model : null;
  const types = model ? model.types.filter((t) => !t.archived).map((t) => ({ key: t.key, name: typeLabels(model)(t.key) })) : [];
  return (
    <SettingsPage className="sx-cfg" title="Documents and emails"
        description="What a record prints as a PDF, and what an automation sends by email.">
      {templates.length === 0 ? <EmptyState title="No documents yet" hint={manage ? "Create one below: name it, pick the record type, then write it with a live preview." : "A manager creates them."} /> : (
        <section className="sx-pane" aria-labelledby="doc-templates">
          <header className="sx-pane-head"><h2 id="doc-templates" className="sx-pane-title">Documents</h2><span className="sx-pane-count">{templates.length}</span></header>
          <ul className="sx-rows" aria-label="Document templates">
            {templates.map((t) => (
              <li key={t.id}>
                <Link href={`/settings/documents/${t.id}`} className="sx-row" data-lead="">
                  <span className="sx-row-icon" aria-hidden><FileText {...ICON} /></span>
                  <span className="sx-row-main">
                    <span className="sx-row-title">{t.name}</span>
                    <span className="sx-row-meta"><span className="wl-mono">{t.key}</span> · for {t.objectTypeKey} records</span>
                  </span>
                  <span className="sx-row-side">
                    {t.archivedAt ? <span className="sx-pill" data-colour="grey">Archived</span>
                      : t.currentVersion ? <span className="sx-pill" data-colour="moss">Version {t.currentVersion} live</span>
                      : <span className="sx-pill" data-colour="sand">Not published yet</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {manage && types.length > 0 && (
        <details className="sx-cfg-item-more">
          <summary>New document</summary>
          <NewTemplateForm types={types} />
        </details>
      )}
      {manage && <EmailTemplates actor={actor} />}
    </SettingsPage>
  );
}
