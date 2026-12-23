import type { Metadata } from "next";
import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { AddDestination } from "@/components/destinations/AddDestination";
import {
  DestinationRowActions,
  TryAgain,
} from "@/components/destinations/DestinationControls";
import { MoreAbout } from "@/components/shell/MoreAbout";
import { ServiceName } from "@/components/settings/ServiceName";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { SettingItem, SettingItems } from "@/components/settings/SettingItem";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import {
  listDestinations,
  manageRefusal,
} from "@/lib/destinations/destinations";
import {
  DESTINATION_COPY,
  KIND_WORDS,
  STATE_WORDS,
} from "@/lib/destinations/words";
import {
  addDestinationAction,
  testDestinationAction,
  turnOffDestinationAction,
  turnOnDestinationAction,
} from "./actions";
import { Icon } from "@/packages/brand/react/icons";
import { CompaniesHouseKeyForm } from "@/components/outbound/CompaniesHouseKeyForm";
import { companiesHouseKeySet } from "@/lib/outbound/companies-house";
import { AdsKey } from "./AdsKey";
import { removeCompaniesHouseKeyAction, setCompaniesHouseKeyAction } from "./companies-house-actions";
import { Fennec } from "./Fennec";
import { PostingService } from "./PostingService";

export const metadata: Metadata = { title: "Connections" };
export const dynamic = "force-dynamic";

/**
 * The places it posts to are everyone's to see, with Send a test and Turn off; the keys and the link to Fennec
 * are a manager's.
 */
export default async function ConnectionsPage() {
  const user = await requirePageUser();
  const manage = manageRefusal(user) === null;
  const [list, registerKey] = await Promise.all([listDestinations(getDb()), companiesHouseKeySet(getDb())]);
  const add = (primary: boolean) => (
    <AddDestination action={addDestinationAction} primary={primary} />
  );
  return (
    <SettingsFrame user={user} current="connections">
      <SettingsSection
        id="destinations"
        title={DESTINATION_COPY.title}
        description={DESTINATION_COPY.blurb}
        actions={manage && list.length > 0 ? add(false) : undefined}
      >
        <div className="growth-stack">
          {list.length === 0 ? (
            <EmptyState
              headingLevel={3}
              title={DESTINATION_COPY.emptyTitle}
              hint={DESTINATION_COPY.emptyHint}
              action={manage ? add(true) : undefined}
            />
          ) : (
            <SettingItems label={DESTINATION_COPY.title}>
              {list.map((d) => (
                <SettingItem
                  key={d.id}
                  title={
                    <Link asChild>
                      <NextLink href={`/settings/connections/${d.id}`}>
                        <ServiceName service={d.kind} fallback="webhook">
                          {d.name}
                        </ServiceName>
                      </NextLink>
                    </Link>
                  }
                  sub={
                    <>
                      {`${KIND_WORDS[d.kind]}, ${d.addressHint}. `}
                      {d.lastPostedAt ? (
                        <>
                          Last posted{" "}
                          <LocalTime
                            at={d.lastPostedAt.toISOString()}
                            format="relative"
                          />
                        </>
                      ) : (
                        "Nothing posted yet"
                      )}
                    </>
                  }
                  aside={
                    <Chip tone={STATE_WORDS[d.state].tone}>
                      {STATE_WORDS[d.state].label}
                    </Chip>
                  }
                  actions={
                    <DestinationRowActions
                      name={d.name}
                      state={d.state}
                      manage={manage}
                      test={testDestinationAction.bind(null, d.id)}
                      turnOff={turnOffDestinationAction.bind(null, d.id)}
                      turnOn={turnOnDestinationAction.bind(null, d.id)}
                    />
                  }
                >
                  {d.state === "failing" && d.lastError ? (
                    <div className="growth-destination-problem">
                      <p role="status">
                        <Icon name="alert-triangle" /> {d.lastError}
                      </p>
                      {manage ? (
                        <TryAgain
                          turnOn={turnOnDestinationAction.bind(null, d.id)}
                        />
                      ) : null}
                    </div>
                  ) : null}
                  {d.usedBy.length > 0 ? (
                    <p className="growth-muted growth-measure">
                      {"Posts for "}
                      {d.usedBy.map((u, i) => (
                        <span key={u.href}>
                          {i > 0 ? ", " : null}
                          <Link asChild>
                            <NextLink href={u.href}>{u.label}</NextLink>
                          </Link>
                        </span>
                      ))}
                    </p>
                  ) : null}
                </SettingItem>
              ))}
            </SettingItems>
          )}
          <div className="growth-stack-tight growth-destination-foot">
            <MoreAbout title="What a post carries, and what stays outside">
              <p>{DESTINATION_COPY.copiesLeave}</p>
            </MoreAbout>
            <p className="growth-muted growth-measure">
              {DESTINATION_COPY.suiteEvents}
            </p>
          </div>
        </div>
      </SettingsSection>
      {manage ? (
        <>
          <PostingService />
          <AdsKey />
          <Fennec />
          <SettingsSection
            id="companies-house"
            title="Companies House"
            description="With a key, a UK prospect's company can be checked against the register: a limited company makes its address a business one. The check is offered while the United Kingdom's outreach rule is on."
            actions={<Chip tone={registerKey ? "success" : "neutral"}>{registerKey ? "Key kept" : "No key"}</Chip>}
          >
            <CompaniesHouseKeyForm set={setCompaniesHouseKeyAction} remove={removeCompaniesHouseKeyAction} kept={registerKey} />
          </SettingsSection>
        </>
      ) : null}
    </SettingsFrame>
  );
}
