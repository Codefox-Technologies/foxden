import NextLink from "next/link";
import { FromApp } from "@/packages/brand/react/OtherApp";
import { buttonClass, Chip, Select } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Facts } from "@/packages/brand/react/Frame";
import { Field } from "@/packages/brand/react/Form";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { SettingsSection } from "@/components/settings/Section";
import { PanelForm } from "@/components/outbound/PanelForm";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { addReasonAction, checkAddressAction, checkCompanyAction, leaveAloneAction, saidYesAction, setFactsAction } from "./person-actions";
import { getDb } from "@/lib/db/client";
import { companiesHouseDrawn } from "@/lib/outbound/companies-house";
import { getProspect } from "@/lib/outbound/prospects";
import { rulesInForce } from "@/lib/outbound/rules/store";
import { ADDRESS_CHECK_WORDS, PROSPECT_COPY, regionName } from "@/lib/outbound/words";

/** "Said yes" records a person's agreement: a person's act on this screen, never a tool's. */
export async function PersonDrawer({ contactId, closeHref }: { contactId: string; closeHref: string }) {
  const db = getDb();
  const [row, rules, ch] = await Promise.all([getProspect(db, contactId), rulesInForce(db), companiesHouseDrawn(db)]);
  // Archived, or not one of Fennec's while Fennec is linked: outreach holds nothing of theirs, and their contact
  // page does.
  if (!row)
    return (
      <UrlDrawer title="Someone in this sequence" closeHref={closeHref}>
        <EmptyState
          headingLevel={3}
          title="Outreach knows nothing more of them"
          hint="Everything else known of them is on their contact page."
          action={
            <NextLink className={buttonClass({ variant: "secondary" })} href={`/contacts/${encodeURIComponent(contactId)}`}>
              Their contact page
            </NextLink>
          }
        />
      </UrlDrawer>
    );
  const ownRules = [...rules.keys()].some((r) => r !== "*");
  return (
    <UrlDrawer title={row.name} subtitle={[row.title, row.company].filter(Boolean).join(", ") || row.email} closeHref={closeHref}>
      {row.answerWords ? <Alert tone="info" title={PROSPECT_COPY.answers[row.answer]}>{row.answerWords}</Alert> : null}
      <SettingsSection id="why-now" title="Why now" description="Short, dated reasons to write, theirs and their company's. Each is kept 60 days.">
        {row.reasons.length ? (
          <List>
            {row.reasons.map((r) => (
              <ListItem key={r.id} wrap title={r.words} meta={<LocalTime at={r.seenAt.toISOString()} format="date" />} trail={r.sourceUrl ? <a href={r.sourceUrl} rel="noreferrer noopener" target="_blank">Source</a> : undefined} sub={r.company ? "About their company" : undefined} />
            ))}
          </List>
        ) : (
          <EmptyState bare headingLevel={3} title="No reason yet" hint="Add one below: something they or their company did that makes now the time to write." />
        )}
        <PanelForm action={addReasonAction} submit="Add the reason" pending="Adding…" secondary>
          <input type="hidden" name="contact_id" value={row.contactId} />
          <Field label="Why write now" hint="One sentence, up to 140 characters, with no link inside.">
            <Input name="words" maxLength={140} required />
          </Field>
          <Field label="Where you saw it" optional>
            <Input name="source_url" type="url" placeholder="https://" />
          </Field>
        </PanelForm>
      </SettingsSection>

      <SettingsSection id="fit" title="Their company and score" description="Their company as it is in Customers, and their marketing score.">
        <Facts
          items={[
            { label: "Industry", value: row.industry },
            { label: "Company size", value: row.size },
            { label: "Marketing score", value: row.score === null ? null : String(Math.round(row.score)) },
          ]}
        />
      </SettingsSection>
      <SettingsSection id="where" title="Where they are" description="The rule that applies follows their country.">
        <Facts items={[{ label: "Region", value: row.region ? regionName(row.region) : null }, { label: "How it was found", value: row.regionHow ? PROSPECT_COPY.regionHow[row.regionHow as keyof typeof PROSPECT_COPY.regionHow] : null }]} />
        <PanelForm action={setFactsAction} submit="Change the region" pending="Saving…" secondary>
          <input type="hidden" name="contact_id" value={row.contactId} />
          <Field label="Country" hint="Two letters, like GB or ZA.">
            <Input name="region" defaultValue={row.region ?? ""} maxLength={2} />
          </Field>
        </PanelForm>
      </SettingsSection>

      <SettingsSection id="address" title="Their address" description="Checked before anyone writes: its form, that the domain receives mail, not a throwaway service, and how it is marked in Customers.">
        <p>
          {row.email}{" "}
          {row.addressCheck ? (
            <Chip tone={row.addressCheck.verdict === "ok" ? "success" : "danger"}>{ADDRESS_CHECK_WORDS[row.addressCheck.verdict as keyof typeof ADDRESS_CHECK_WORDS]}</Chip>
          ) : (
            <Chip tone="quiet">Not checked</Chip>
          )}
        </p>
        <PanelForm action={checkAddressAction} submit={row.addressCheck ? "Check again" : "Check it"} pending="Checking…" secondary>
          <input type="hidden" name="contact_id" value={row.contactId} />
        </PanelForm>
      </SettingsSection>

      {ownRules ? (
        <SettingsSection id="subscriber" title="What the rules read" description="Whether they subscribe as a company, and the page that published their address.">
          <PanelForm action={setFactsAction} submit="Save" pending="Saving…" secondary>
            <input type="hidden" name="contact_id" value={row.contactId} />
            <Field label="They subscribe as">
              <Select name="subscriber" defaultValue="unknown">
                <option value="unknown">Not known</option>
                <option value="corporate">A company</option>
                <option value="individual">An individual</option>
              </Select>
            </Field>
            <Field label="Published at" optional hint="Where their address was published, http or https.">
              <Input name="published_url" type="url" placeholder="https://" />
            </Field>
          </PanelForm>
          {ch ? (
            <PanelForm action={checkCompanyAction} submit="Check at Companies House" pending="Asking…" secondary>
              <input type="hidden" name="contact_id" value={row.contactId} />
              <Field label="Company name or number">
                <Input name="query" defaultValue={row.company ?? ""} />
              </Field>
            </PanelForm>
          ) : null}
        </SettingsSection>
      ) : null}

      <SettingsSection id="said-yes" title="Said yes" description="Record that they agreed to hear from you, with what they said. Only a person records this.">
        <PanelForm action={saidYesAction} submit="Record their yes" pending="Recording…" secondary>
          <input type="hidden" name="contact_id" value={row.contactId} />
          <Field label="To">
            <Select name="channel" defaultValue="outreach">
              <option value="outreach">Emails from your sequences</option>
              <option value="whatsapp">WhatsApp messages</option>
            </Select>
          </Field>
          <Field label="What they said, and where" hint="Up to 500 characters.">
            <Textarea name="said" maxLength={500} required />
          </Field>
        </PanelForm>
      </SettingsSection>
      <SettingsSection id="leave-alone" title="Leave alone" description="Every sequence of theirs stops, their address goes on the do-not-mail list, and it is marked in Customers.">
        <PanelForm action={leaveAloneAction} submit="Leave them alone" pending="Stopping…" secondary confirm={`Leave ${row.name} alone? Every sequence of theirs stops, their address goes on the do-not-mail list, and it is marked in Customers.`}>
          <input type="hidden" name="contact_id" value={row.contactId} />
        </PanelForm>
      </SettingsSection>
      {row.fennecUrl ? (
        <p>
          <FromApp app="fennec" href={row.fennecUrl}>Open in Customers</FromApp>
        </p>
      ) : null}
    </UrlDrawer>
  );
}
