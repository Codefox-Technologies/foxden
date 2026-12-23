import { and, asc, eq, isNull } from "drizzle-orm";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { Select } from "@brand/react/controls";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/ui";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { logoAndPhotoCoverage } from "@/modules/brand-kit/backfill";
import { allPaperKinds, closingPaperWord } from "@/modules/paper/kinds";
import { getSettings } from "@/modules/settings/registry";
import { SaveRow, SettingsForms, SettingsSection } from "../components";
import { findLogosAndPhotosAction, setCorsacViewPushAction, setCorsacViewPushUnownedAction, setDocumentOpenEmailAction, setLogoServicesAction, setLookupsAction, setMissedCallBlocklistAction } from "../option-actions";

const checkCls = "mt-0.5 size-4 shrink-0 accent-[var(--fx-accent-fill)]";
const inputCls = "fx-input";

const LOOKUPS = [
  {
    key: "brandKitAutoScrape",
    title: "Read a new company's website for its logo, colours and fonts",
    line: "Once, when a company gains a website. A kit already read stays as it is.",
  },
  {
    key: "companyWebsiteFromEmail",
    title: "Fill in a missing website from its people's email domain",
    line: "Only when every work address at the company uses one domain that answers, and nobody at another company uses it.",
  },
  {
    key: "contactPhotoAutoScrape",
    title: "Find contact photos on company team pages",
    line: "When a named contact is added or their company gains a website. A photo already there is kept.",
  },
  {
    key: "gravatarPhotos",
    title: "Look up photos on Gravatar",
    line: "Sends Gravatar a SHA-256 hash of each contact's email address, never the address.",
  },
] as const;

export async function BackgroundOptions() {
  const adminOrigin = originFor("management", process.env);
  const [settings, coverage, paperKinds, closingPaper] = await Promise.all([getSettings(db), logoAndPhotoCoverage(db), allPaperKinds(db), closingPaperWord(db)]);
  // People only: these settings name who is told, and the agent has no phone.
  const people = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(and(isNull(users.disabledAt), eq(users.kind, "person")))
    .orderBy(asc(users.name));
  const viewPushUnownedKnown = people.some((p) => p.email.toLowerCase() === settings.corsacViewPushUnowned);

  return (
    <>
        <SettingsSection
          id="lookups"
          title="What Fennec looks up by itself"
          description="Each runs in the background when a record is added. Off, nothing is fetched unless somebody asks on the record."
        >
          <SettingsForms>
            <ActionForm action={setLookupsAction} className="space-y-4">
              {LOOKUPS.map(({ key, title, line }) => (
                <label key={key} className="flex items-start gap-3 text-sm">
                  <input type="checkbox" name={key} defaultChecked={settings[key]} className={checkCls} />
                  <span>
                    <span className="font-semibold">{title}</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{line}</span>
                  </span>
                </label>
              ))}
              <SaveRow />
            </ActionForm>
            <ActionForm action={setLogoServicesAction} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Brandfetch client ID">
                  <input name="brandfetchClientId" defaultValue={settings.brandfetchClientId} autoComplete="off" className={inputCls} />
                </Field>
                <Field label="Logo.dev publishable key">
                  <input name="logoDevKey" defaultValue={settings.logoDevKey} placeholder="pk_…" autoComplete="off" className={inputCls} />
                </Field>
              </div>
              <SaveRow
                note={<p>Optional: your own key for a logo service, for a website that gives no logo. The service sees each company&apos;s domain. Brandfetch is asked first when both are set.</p>}
              />
            </ActionForm>
            <ActionForm action={findLogosAndPhotosAction} className="space-y-4">
              <SaveRow
                label="Find missing logos and photos now"
                note={<p>{`${coverage.companiesWithLogo} of ${coverage.companies} companies show a logo, and ${coverage.peopleWithPhoto} of ${coverage.people} people a photo.`}</p>}
              />
            </ActionForm>
          </SettingsForms>
        </SettingsSection>
        {features.cloudtalkWebhook() ? (
          <SettingsSection
            id="missed-calls"
            title="Missed-call blocklist"
            description="Numbers that never raise a call-back task when nobody answers."
            help="Comma-separated. The call is still logged, and marked as blocked."
          >
            <ActionForm action={setMissedCallBlocklistAction} className="space-y-4">
              <Field label="Numbers">
                <input
                  name="blocklist"
                  defaultValue={settings.missedCallBlocklist.join(", ")}
                  placeholder="+27 11 555 0000, 0800123456"
                  className={inputCls}
                />
              </Field>
              <SaveRow
                note={
                  <p>
                    {settings.missedCallBlocklist.length === 0
                      ? "Nothing blocked: every missed inbound call raises a task."
                      : `${settings.missedCallBlocklist.length} number${settings.missedCallBlocklist.length === 1 ? "" : "s"} blocked.`}
                  </p>
                }
              />
            </ActionForm>
          </SettingsSection>
        ) : null}
        {features.corsacActivity() ? (
          <SettingsSection
            id="view-alerts"
            title="Tell the owner when a signer opens a document"
            description="A pop-up or an email for the owner the moment a signer opens a document."
            help="The open is on the opportunity's timeline either way. On an opportunity nobody owns, both go to whoever is chosen below."
          >
            <SettingsForms>
              <ActionForm action={setCorsacViewPushAction} className="space-y-4">
                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    name="corsacViewPush"
                    defaultChecked={settings.corsacViewPush}
                    className={checkCls}
                  />
                  <span>
                    <span className="font-semibold">Pop up on the owner's phone</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                      Only while the document is still unsigned, it is checked again the moment before anything is sent.
                      Working hours only: a view at 02:00 waits for one summary the next working morning. Leave it off for
                      the first few days and read the timeline lines instead; a pop-up that fires on the wrong deal once is
                      ignored for ever after.
                    </span>
                  </span>
                </label>
                <SaveRow
                  note={settings.corsacViewPush && !features.push() ? (
                      <p className="text-xs font-medium text-danger-600" role="alert">
                        No phone rings yet: this server has no web push. Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY in its
                        environment and restart it.
                      </p>
                    ) : null
                  }
                />
              </ActionForm>
              <ActionForm action={setCorsacViewPushUnownedAction} className="space-y-4">
                <Field label="Who hears about opens on a deal nobody owns">
                  <Select
                    // Remounted on save, for the reason the Delivery owner select gives.
                    key={settings.corsacViewPushUnowned}
                    name="corsacViewPushUnowned"
                    defaultValue={settings.corsacViewPushUnowned}
                  >
                    <option value="">Every manager</option>
                    {settings.corsacViewPushUnowned && !viewPushUnownedKnown ? (
                      <option value={settings.corsacViewPushUnowned}>
                        {settings.corsacViewPushUnowned} (not an active user)
                      </option>
                    ) : null}
                    {people.map((p) => (
                      <option key={p.email} value={p.email.toLowerCase()}>
                        {p.name} ({p.email})
                      </option>
                    ))}
                  </Select>
                </Field>
                <SaveRow
                  note={
                    <p>
                      {settings.corsacViewPushUnowned && viewPushUnownedKnown
                        ? `An open on a deal nobody owns goes to ${settings.corsacViewPushUnowned}, and nobody else.`
                        : "An open on a deal nobody owns goes to every manager."}{" "}
                      A deal whose owner has left counts as nobody&apos;s. A signed {closingPaper} on an unowned deal still goes to the
                      managers.
                    </p>
                  }
                />
              </ActionForm>
              <ActionForm action={setDocumentOpenEmailAction} className="space-y-4">
                <fieldset className="space-y-2 text-sm">
                  <legend className="font-semibold">Email the owner when a signer opens a document</legend>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Only for agreements Fennec drew in Corsac, on an open deal, once per signer per document, at any hour
                    and whether or not the pop-up is on. Needs Corsac agreements and outbound email.
                  </p>
                  <div className="flex flex-wrap gap-4 pt-1">
                    {paperKinds.map(({ key: kind, label }) => (
                      <label key={kind} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          name="documentOpenEmail"
                          value={kind}
                          defaultChecked={settings.documentOpenEmail.includes(kind)}
                          className={checkCls}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                </fieldset>
                {/* The email needs a document Fennec drew: a view of one made by hand carries no kind, and queues nothing. */}
                <SaveRow
                  note={settings.documentOpenEmail.length > 0 && !features.corsacPaper() ? (
                      <p className="text-xs font-medium text-danger-600" role="alert">
                        Nobody is emailed yet: this server draws no agreements in Corsac, and only an agreement Fennec drew sends
                        one. Ask whoever runs this server to{" "}
                        {adminOrigin ? <a className="underline" href={`${adminOrigin}/products`}>connect Corsac</a> : "connect Corsac"}.
                      </p>
                    ) : settings.documentOpenEmail.length > 0 && !features.email() ? (
                      <p className="text-xs font-medium text-danger-600" role="alert">
                        Nobody is emailed yet: this server has no mail provider. Set RESEND_API_KEY in its environment and
                        restart it.
                      </p>
                    ) : (
                      <p>
                        {settings.documentOpenEmail.length > 0
                          ? `The owner is emailed the moment a signer first opens the ${settings.documentOpenEmail.map((kind) => kind.toUpperCase()).join(" or ")}.`
                          : "Nobody is emailed when a signer opens a document."}
                      </p>
                    )
                  }
                />
              </ActionForm>
            </SettingsForms>
          </SettingsSection>
        ) : null}
    </>
  );
}
