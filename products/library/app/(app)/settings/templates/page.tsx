import type { Metadata } from "next";
import Link from "next/link";
import { requireAdminPageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { organisationTemplates } from "@/lib/templates/list";
import { starterState } from "@/lib/templates/starters";
import { StarterTemplatesForm } from "@/components/templates/StarterTemplatesForm";
import { EmptyState } from "@/packages/brand/react/feedback";
import { PageGlyphIcon } from "@/components/spaces/PageGlyph";
import { ListBand } from "@/components/shell/ListBand";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "Templates" };

/**
 * Settings, Templates (design §7.2), an admin's: the organisation's templates, each a page someone here
 * made one, which New page offers in every space that takes them. Only those the admin can read are
 * listed (§7.5: a private space is its members' alone, admins included). A template is made, narrowed
 * to its space or stopped from its page's menu. Anyone else is answered as if the page were not there.
 */
export default async function TemplatesSettingsPage() {
  const user = await requireAdminPageUser();
  const templates = await organisationTemplates(getDb(), viewerOf(user));
  const state = await starterState(getDb(), viewerOf(user));
  const missing = state.missing.map((s) => s.title);
  const bare = state.bare.map((t) => t.plural);
  return (
    <SettingsFrame page="templates" manage description="Pages a new page can start from, in any space.">
      <section className="lib-section" aria-label="Your company's templates">
        {templates.length ? (
          <div className="lib-card-list">
          <ListBand label="Your company's templates" count={templates.length} one="template" many="templates" />
          <ul className="lib-rows lib-rows-ruled lib-template-rows">
            {templates.map((t) => (
              <li key={t.id} className="lib-row-item">
                <PageGlyphIcon glyph="doc" template={t.scope} />
                <Link href={`/p/${t.id}`} className="lib-row-title">{t.title}</Link>
                <span className="lib-row-meta">In {t.spaceName}</span>
              </li>
            ))}
          </ul>
          </div>
        ) : (
          <EmptyState title="No templates yet" hint="Open any page, choose More actions, then Make a template. It is then offered whenever someone makes a new page." />
        )}
        {templates.length > 0 && <p className="fx-hint">To make another, open any page, choose More actions, then Make a template. To change or stop one, open it and use the same menu.</p>}
      </section>
      {(missing.length > 0 || bare.length > 0) && (
        <section className="lib-section" aria-labelledby="templates-starters">
          <h2 id="templates-starters">Starter templates</h2>
          <StarterTemplatesForm missing={missing} bare={bare} />
        </section>
      )}
    </SettingsFrame>
  );
}
