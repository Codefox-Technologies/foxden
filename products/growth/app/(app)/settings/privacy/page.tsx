import type { Metadata } from "next";
import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { Link } from "@/packages/brand/react/Link";
import { Facts } from "@/packages/brand/react/Frame";
import { WaitingForYou } from "@/components/outward/WaitingForYou";
import { KeepingForm } from "@/components/listening/ListeningSettingsForms";
import { SettingsSection } from "@/components/settings/Section";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { ERASE_COPY, PERSON_COPY } from "@/lib/compliance/people/copy";
import { getDb } from "@/lib/db/client";
import { waitingLooks } from "@/lib/home/brief";
import { getListeningSettings } from "@/lib/listening/settings";
import { keepWords, SETTINGS_COPY } from "@/lib/listening/words";
import { HOLD_COPY, holdOn } from "@/lib/outward/hold";
import { waitingForPeople } from "@/lib/outward/registry";
import { getRevenueSettings } from "@/lib/revenue/rules";
import { getTracking } from "@/lib/tracking/setting";
import { saveListeningSettingsAction } from "../listening/actions";
import { AdsConsent } from "./AdsConsent";
import { saveKeepingAction, setAgentHoldAction } from "./actions";
import { FindPerson } from "./FindPerson";
import { findPersonAction } from "./person-actions";
import { AgentHoldSetting, KeepMonthsForm } from "./PrivacyForms";

export const metadata: Metadata = { title: "Privacy" };
export const dynamic = "force-dynamic";

const months = (n: number | null) => (n === null ? "Until deleted" : n === 1 ? "1 month" : `${n} months`);

export default async function PrivacyPage({ searchParams }: { searchParams: Promise<{ erased?: string; left?: string }> }) {
  const user = await requirePageUser();
  const db = getDb();
  const manager = canManage(user) && user.kind !== "agent";
  const [query, hold, waiting, rules, opens, listening] = await Promise.all([searchParams, holdOn(db), waitingForPeople(db, user, "person_erase"), getRevenueSettings(db), getTracking(db), getListeningSettings(db)]);
  const erased = query.erased === undefined ? null : ERASE_COPY.erased(Number(query.erased) || 0, Number(query.left) || 0);
  return (
    <SettingsFrame user={user} current="privacy">
      <WaitingForYou items={waiting} looks={await waitingLooks(db, waiting)} />

      <SettingsSection
        id="assistants"
        title="What an assistant asks for waits for a person"
        description={hold ? HOLD_COPY.on : HOLD_COPY.off}
        actions={
          <>
            <Chip tone={hold ? "success" : "warning"}>{hold ? "On" : "Off"}</Chip>
            {manager ? <AgentHoldSetting action={setAgentHoldAction} on={hold} label={HOLD_COPY.label} offWords={HOLD_COPY.off} /> : null}
          </>
        }
      />

      <SettingsSection
        id="person"
        title={PERSON_COPY.title}
        description={manager ? PERSON_COPY.blurb : PERSON_COPY.refuse}
        actions={
          manager ? (
            <Link asChild>
              <NextLink href="/settings/activity?show=privacy">Requests handled</NextLink>
            </Link>
          ) : undefined
        }
      >
        {manager ? (
          <div className="growth-stack">
            {erased ? <p role="status">{erased}</p> : null}
            <FindPerson find={findPersonAction} />
          </div>
        ) : null}
      </SettingsSection>

      <SettingsSection id="keeping" title="How long it is kept" description="After this, what names a person goes and the counts stay.">
        {manager ? (
          <KeepMonthsForm visits={rules.visitsKeepMonths} opens={opens.keepMonths} save={saveKeepingAction} />
        ) : (
          <Facts
            columns={1}
            items={[
              { label: "Visits to your website", value: months(rules.visitsKeepMonths) },
              { label: "Opens and clicks in email", value: months(opens.keepMonths) },
            ]}
          />
        )}
      </SettingsSection>

      <SettingsSection id="heard" title={SETTINGS_COPY.keepTitle} description={SETTINGS_COPY.keepLine}>
        {manager ? (
          <KeepingForm keepDays={listening.keepDays} exportLeaveOutWho={listening.exportLeaveOutWho} authorsNameOnly={listening.authorsNameOnly} save={saveListeningSettingsAction} />
        ) : (
          <Facts
            columns={1}
            items={[
              { label: SETTINGS_COPY.keepLabel, value: keepWords(listening.keepDays) },
              { label: SETTINGS_COPY.exportSwitch, value: listening.exportLeaveOutWho ? "On" : "Off" },
              { label: SETTINGS_COPY.nameOnlySwitch, value: listening.authorsNameOnly ? "On" : "Off" },
            ]}
          />
        )}
      </SettingsSection>

      <AdsConsent user={user} />
    </SettingsFrame>
  );
}
