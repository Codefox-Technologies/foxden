import type { Metadata } from "next";
import { VISIBILITY_COPY, VISIBILITY_FIELD, VISIBILITY_ORDER } from "@codefox/shared/access";
import dash from "@/components/dashboard/dashboard.module.css";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { getInstanceSettings } from "@/lib/settings";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Facts, HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import DefaultSharingForm from "../organization/DefaultSharingForm";
import AskAnAdmin from "../AskAnAdmin";
import s from "../settings.module.css";
import { orgName } from "@/lib/config/org";
import { playgroundOn } from "@/lib/playground";
import { PLAYGROUND_SHARING_LINE } from "@/lib/playground-settings";

export const metadata: Metadata = { title: "Sharing" };
export const dynamic = "force-dynamic";

/** Corsac's words around the shared ones: in Corsac only a document's owner changes its level. */
const PER_DOCUMENT = "Each document's owner can change its level afterwards, from the Sharing card on the document.";

/**
 * Where new documents start on the sharing ladder, and what each rung means.
 *
 * `requirePageUser`, not `requireAdminPageUser` — the only ungated page under
 * /settings, because "who can see my document?" is a member's question too. An
 * admin gets the real setting here, its one home (Company no longer draws it);
 * a member gets the same levels as facts, a Read only note saying who chose the
 * default and where they pick a level themselves, and the admins to ask. Before
 * SIGN-44 both saw three setting rows with no control in any of them, which read
 * as a broken settings page.
 *
 * Every level's words are `VISIBILITY_COPY`, so this is the same sentence the
 * per-document picker shows, and the same one Arctic shows about a meeting.
 */
export default async function SharingSettingsPage() {
  const user = await requirePageUser();
  // The playground is one person's sandbox: every document is private, so there is no default to set and
  // nobody to ask. One line, and never another person's name.
  if (playgroundOn())
    return (
      <>
        <HeadBand composition="collection" className={dash.band}>
          <PageHeader title="Sharing" description="Private to you" />
        </HeadBand>
        <div className={s.body}>
          <p className="fx-hint" data-testid="sharing-playground">{PLAYGROUND_SHARING_LINE}</p>
        </div>
      </>
    );
  const { defaultSharing } = await getInstanceSettings(db);
  const isAdmin = user.role === "admin";
  const org = orgName();

  return (
    <>
      <HeadBand composition="collection" className={dash.band}>
        <PageHeader
          title="Sharing"
          description={`${VISIBILITY_ORDER.length} levels · new documents start with “${VISIBILITY_COPY[defaultSharing].label}”`}
        />
        <ScopeLine scope={org}>
          {isAdmin ? ", where new documents start and who each level reaches" : ", how sharing works here"}
        </ScopeLine>
      </HeadBand>

      <div className={s.body}>
        {isAdmin ? (
          <SettingsSection title="Default sharing" description={`Where every new document starts. ${PER_DOCUMENT}`}>
            <DefaultSharingForm value={defaultSharing} />
          </SettingsSection>
        ) : (
          <>
            <ReadOnlyNote data-testid="sharing-read-only">
              This is how sharing works in {org}. Someone who can manage Corsac chose the level new documents start at; you pick the level for
              each of your documents from the Sharing card on its page. <AskAnAdmin lead="To change the default, ask a manager" />
            </ReadOnlyNote>
            <SettingsSection title="The three levels" description="Who can open a document at each level.">
              <Facts
                items={VISIBILITY_ORDER.map((v) => ({
                  label: VISIBILITY_COPY[v].label,
                  value: (
                    <>
                      {VISIBILITY_COPY[v].blurb}{" "}
                      {v === defaultSharing && <Chip tone="quiet">Default for new documents</Chip>}
                    </>
                  ),
                }))}
              />
            </SettingsSection>
          </>
        )}
        <p className="fx-hint">{VISIBILITY_FIELD.help}</p>
      </div>
    </>
  );
}
