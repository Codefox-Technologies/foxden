import { BellRing, UserRound } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { features } from "@/config/env";
import { requireUser } from "@/lib/session";
import { users } from "@/db/schema";
import { pushSubscriptionCounts } from "@/modules/notifications/service";
import { signInDoor, signInDoors } from "@/modules/auth/sign-in-doors";
import { Badge } from "@/components/ui";
import { EnablePushButton } from "@/components/push-setup";
import { SettingsPageHeader, SettingsRow, SettingsSection, SettingsStack } from "../components";
import { SetPasswordRow } from "../password-form";
import { CloudtalkAgentRow } from "../cloudtalk-agent-form";

export const dynamic = "force-dynamic";

/**
 * Settings > Account: what is one person's own, on the You shelf beside their API keys. It sat at the top of the
 * Workspace page, which now holds only the workspace's (a setting has one home;).
 */
export default async function SettingsAccountPage() {
  const [user, pushCounts, t, tp] = await Promise.all([
    requireUser(),
    pushSubscriptionCounts(db),
    getTranslations("settings.workspace"),
    getTranslations("settings.pages"),
  ]);

  const subscribed = (pushCounts.get(user.id) ?? 0) > 0;
  const door = signInDoor(signInDoors());
  const [ownRow] = await db
    .select({ passwordHash: users.passwordHash, cloudtalkAgentId: users.cloudtalkAgentId })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);

  return (
    <div>
      <SettingsPageHeader icon={UserRound} title={tp("accountTitle")} description={tp("accountDescription")} />

      <SettingsStack>
        {/* You, on this workspace: how you sign in, the CloudTalk phone a
            click rings, and whether this browser gets the pop-ups. Each row
            saves itself, and is only ever your own. */}
        <SettingsSection title="Your account" description="How you sign in, call and get told about things on this browser.">
          <div className="divide-y divide-border">
            {/* Connected to Codefox Admin, sign-in is Admin's: only somebody who already has a password keeps it, as
                the way in while Admin cannot be reached. Nobody is offered a new one here. */}
            {ownRow?.passwordHash || door !== "codefox" ? <SetPasswordRow hasPassword={Boolean(ownRow?.passwordHash)} door={door} /> : null}
            {/* An instance with no CloudTalk at all (no webhook token, no API
                credentials) was still shown a "Calling" section asking for a
                CloudTalk Agent ID, and told the id would make a button appear that
                `call-button.tsx` does not draw. `features.cloudtalk()` is the broad
                predicate (webhook OR call API), which is the right one here: a rep
                on a logging-only instance still has an agent id worth storing. */}
            {features.cloudtalk() ? (
              <CloudtalkAgentRow agentId={ownRow?.cloudtalkAgentId ?? null} apiConfigured={features.cloudtalkCall()} />
            ) : null}
            <SettingsRow
              icon={BellRing}
              title={t("push")}
              description={t("pushDetail")}
              // "Configured" used to mean only that VAPID keys are set on the
              // server: a fact about the deployment, shown on a row about you.
              // A rep whose browser holds no subscription saw the same green
              // badge as one who does, while receiving none of the reminders.
              status={
                !features.push() ? undefined : subscribed
                  ? <Badge tone="good">{t("pushOn")}</Badge>
                  : <Badge tone="warning">{t("pushOff")}</Badge>
              }
              actions={features.push() ? <EnablePushButton /> : <Badge tone="warning" className="h-auto max-w-full whitespace-normal text-left leading-relaxed">{t("pushUnset")}</Badge>}
            />
          </div>
        </SettingsSection>
      </SettingsStack>
    </div>
  );
}
