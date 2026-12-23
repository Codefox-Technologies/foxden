import { Chip } from "@/packages/brand/react/controls";
import { CopyField } from "@/packages/brand/react/copy";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SettingsSection } from "@/components/settings/Section";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { SettingItem, SettingItems } from "@/components/settings/SettingItem";
import { getDb } from "@/lib/db/client";
import { growthHost, listPageDomains, pageDomainsOn } from "@/lib/pages/domains";
import { listShortLinks } from "@/lib/pages/links";
import { DOMAIN_COPY, DOMAIN_STATE_COPY } from "@/lib/pages/words";
import { addPageDomainAction, checkPageDomainAction, removePageDomainAction, setFrontDoorAction } from "./domain-actions";
import { AddPageDomain, FrontDoor, PageDomainActions } from "./DomainForms";


export async function WebAddresses() {
  const db = getDb();
  const domains = await listPageDomains(db);
  const live = domains.some((d) => d.serves === "links") ? (await listShortLinks(db, { state: "live" })).map((v) => ({ id: v.link.id, label: `${v.link.name} (${v.link.code})` })) : [];
  const on = pageDomainsOn();
  const own = growthHost();
  const serves = [
    { value: "pages", label: DOMAIN_COPY.servesChip.pages, description: DOMAIN_COPY.servesPages },
    { value: "links", label: DOMAIN_COPY.servesChip.links, description: DOMAIN_COPY.servesLinks },
  ];
  const add = (primary: boolean) => <AddPageDomain action={addPageDomainAction} primary={primary} rule={DOMAIN_COPY.rule} example="go.yourcompany.com" serves={serves} />;
  return (
    <>
      <SettingsSection id="addresses" title="Your own web addresses" description="Addresses of your own for pages and short links, such as go.yourcompany.com." actions={on && domains.length > 0 ? add(false) : undefined}>
        <div className={on ? "growth-stack" : "growth-stack-loose"}>
          {on ? null : <Alert tone="info">{DOMAIN_COPY.off}</Alert>}
          {domains.length === 0 ? (
            <EmptyState headingLevel={3} title="No address of your own yet" hint={DOMAIN_COPY.empty(`${own}/l/`)} action={on ? add(true) : undefined} />
          ) : (
            <SettingItems label="Web addresses">
              {domains.map((d) => (
                <SettingItem
                  key={d.id}
                  title={d.host}
                  sub={
                    <>
                      {d.checkedAt ? (
                        <>
                          Checked <LocalTime at={d.checkedAt.toISOString()} format="relative" />
                        </>
                      ) : (
                        "Not checked yet"
                      )}
                      {d.serves === "links" ? `, ${DOMAIN_COPY.linksShown(d.links)}` : d.serves === "blog" ? `. ${DOMAIN_COPY.servesBlog}` : `, ${d.pages === 1 ? "1 page" : `${d.pages} pages`} on it`}
                      {d.lastServedAt ? `. ${DOMAIN_COPY.served}.` : ""}
                    </>
                  }
                  aside={
                    <span className="growth-actions">
                      <Chip tone="quiet">{DOMAIN_COPY.servesChip[d.serves]}</Chip>
                      <Chip tone={DOMAIN_STATE_COPY[d.state].tone}>{DOMAIN_STATE_COPY[d.state].label}</Chip>
                    </span>
                  }
                  actions={<PageDomainActions host={d.host} check={checkPageDomainAction.bind(null, d.id)} remove={removePageDomainAction.bind(null, d.id)} />}
                >
                  {d.checkDetail || d.state !== "ready" || d.serves === "links" ? (
                    <div className="growth-stack">
                      {d.checkDetail ? <p>{d.checkDetail}</p> : null}
                      {d.serves === "links" ? (
                        <FrontDoor
                          host={d.host}
                          action={setFrontDoorAction.bind(null, d.id)}
                          current={d.frontDoor?.live ? d.frontDoor.id : ""}
                          links={live}
                          line={DOMAIN_COPY.frontDoorLine(d.host)}
                          none={DOMAIN_COPY.frontDoorNone}
                        />
                      ) : null}
                      {d.state === "ready" ? null : (
                        <>
                          <p className="growth-muted">Make this CNAME record at the company that holds your domain&apos;s DNS:</p>
                          <div className="growth-columns">
                            <div className="growth-stack-tight">
                              <span className="growth-muted">Name</span>
                              <CopyField value={d.host} label={`The record's name for ${d.host}`} action="Copy" />
                            </div>
                            <div className="growth-stack-tight">
                              <span className="growth-muted">Value</span>
                              <CopyField value={own} label={`The record's value for ${d.host}`} action="Copy" />
                            </div>
                          </div>
                          <p className="growth-muted">{`Where your DNS host cannot make a CNAME here, make an A record to the address ${own} has instead.`}</p>
                        </>
                      )}
                    </div>
                  ) : null}
                </SettingItem>
              ))}
            </SettingItems>
          )}
        </div>
      </SettingsSection>
    </>
  );
}
