import { Accordion } from "@/packages/brand/react/Navigation";
import { EmptyState } from "@/packages/brand/react/feedback";
import { ArchiveSettingsForm } from "@/components/emails/ArchiveControls";
import { updateArchiveAction } from "@/components/emails/archive-actions";
import { StateMark } from "@/components/moments/StateMark";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { count } from "@/lib/audience/words";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { ARCHIVE_REFUSE, listArchives, signUpForms } from "@/lib/emails/archive";
import { ARCHIVE_SCREEN_WORDS } from "@/lib/emails/words";
import "@/components/emails/emails.css";

export async function Archives({ user, closeHref }: { user: User; closeHref: string }) {
  const db = getDb();
  const archives = (await listArchives(db)).sort((a, b) => Number(b.on) - Number(a.on));
  const forms = await Promise.all(archives.map((a) => signUpForms(db, a.topic.id)));
  return (
    <UrlDrawer title="Public archives" subtitle={ARCHIVE_SCREEN_WORDS.about} closeHref={closeHref}>
      {archives.length === 0 ? (
        <EmptyState headingLevel={3} title={ARCHIVE_SCREEN_WORDS.noTopicsTitle} hint={ARCHIVE_SCREEN_WORDS.noTopicsHint} />
      ) : (
        <Accordion
          items={archives.map((a, i) => ({
            value: a.topic.id,
            title: (
              <span className="growth-chips">
                {a.topic.name}
                <StateMark state={a.on ? "live" : "draft"} label={a.on ? `On, ${count(a.shown, "email", "emails")}` : "Off"} />
              </span>
            ),
            content: (
              <ArchiveSettingsForm
                archive={a}
                host={new URL(env().BASE_URL).host}
                forms={forms[i]!}
                manage={canManage(user)}
                addressFixed={a.shown > 0 ? ARCHIVE_REFUSE.addressFixed : null}
                words={{ manageOnly: ARCHIVE_SCREEN_WORDS.manageOnly }}
                action={updateArchiveAction.bind(null, a.topic.id)}
              />
            ),
          }))}
        />
      )}
    </UrlDrawer>
  );
}
