import { ProfileFrame, requireProfile } from "../frame";
import { NoticeChoices } from "./choices";

const TITLE = "Notifications";
export const metadata = { title: TITLE };
export const dynamic = "force-dynamic";

/**
 * What every app tells a person, in one place: one choice per app, and the few that are about more than on or off (a
 * digest, a recap). Each app keeps its own answer; this page reads and sets them through the suite's inbox
 * (`modules/suite-inbox`), and every app's bell leads here.
 */
export default async function NotificationsPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const { from } = await searchParams;
  const profile = await requireProfile("/profile/notifications", from);
  return (
    <ProfileFrame profile={profile} from={from} wide>
      <h2 className="mt-2 text-lg font-semibold tracking-tight text-fg">{TITLE}</h2>
      <p className="mt-1 text-sm text-muted-fg">How each app reaches you. The bell is the same one in every app. Changes save as you make them.</p>
      <NoticeChoices />
    </ProfileFrame>
  );
}
