import { Share2 } from "lucide-react";
import {
  SHARING_COPY,
  VISIBILITY_COPY,
  VISIBILITY_ORDER,
} from "@codefox/shared/access";
import { features } from "@/config/env";
import { requireUser } from "@/lib/session";
import { SettingsPageHeader, SettingsSection, SettingsStack } from "../components";

export const dynamic = "force-dynamic";

/**
 * Who can see what you create.
 *
 * `requireUser`, not `requireAdmin` — the one ungated page under /settings,
 * matching `ACCESS_SETTINGS_IA`'s `adminOnly: false` and the equivalent pages
 * in Arctic and Corsac.
 *
 * **Fennec has no per-record sharing ladder, on purpose.** A CRM where reps can
 * hide deals from each other is a worse CRM, and nobody asked for one. What the
 * page does instead is say that out loud, in the same voice and the same place
 * the other two products explain their levels — so somebody moving between
 * Fennec, Arctic and Corsac learns one model with one honest exception, rather
 * than finding a settings section missing and having to infer why.
 *
 * The suite half — the sentence naming Arctic or Corsac Sign, and the levels
 * section — shows only on an instance connected to one of them, and names only
 * the one it is connected to. A Fennec running alone was being told that its
 * sharing rules govern products its organisation does not run.
 */
export default async function SharingSettingsPage() {
  await requireUser();
  const arctic = features.arcticWebhook();
  const corsac = features.corsac() || features.corsacActivity() || features.corsacPaper();
  const suiteNote =
    arctic && corsac
      ? SHARING_COPY.suiteNote.both
      : arctic
        ? SHARING_COPY.suiteNote.arctic
        : corsac
          ? SHARING_COPY.suiteNote.corsac
          : null;

  return (
    <div>
      <SettingsPageHeader
        icon={Share2}
        title={SHARING_COPY.title}
        description={SHARING_COPY.blurb}
      />

      <SettingsStack>
        <SettingsSection title="In this workspace" description="Who sees the records your team creates here.">
          {/* SettingsSection already pads its body; this page was adding its own
              on top, so its text sat 40px from the card edge where every other
              settings screen sits at 20. */}
          <p className="text-sm leading-relaxed text-muted-foreground">
            {SHARING_COPY.alwaysOrgNote}
            {suiteNote ? ` ${suiteNote}` : null}
          </p>
        </SettingsSection>

        {suiteNote ? (
          <SettingsSection
            title="Sharing levels across the suite"
            description="What these words mean wherever you meet them."
            flush
          >
            <dl className="divide-y divide-border/60 px-5">
              {VISIBILITY_ORDER.map((v) => (
                <div
                  key={v}
                  className="flex flex-col gap-1 py-3.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6"
                >
                  <dt className="text-sm font-semibold text-foreground">
                    {VISIBILITY_COPY[v].label}
                  </dt>
                  <dd className="text-sm text-muted-foreground sm:max-w-[52ch] sm:text-right">
                    {VISIBILITY_COPY[v].audience}
                  </dd>
                </div>
              ))}
            </dl>
          </SettingsSection>
        ) : null}
      </SettingsStack>
    </div>
  );
}
