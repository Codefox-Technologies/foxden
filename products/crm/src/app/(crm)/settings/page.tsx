import { AtSign, CalendarOff, Clock3, Globe2, Mail, Pencil, Phone, Settings2 } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { OPTIONAL_MODULES, allowedEmailDomains, businessHolidays, businessHours, businessTimeZone, businessWeek, features, ignoredEmailDomains, phoneRegion } from "@/config/env";
import { requireUser } from "@/lib/session";
import { serverSetupUrl, workspaceAdminUrl, workspaceProfile } from "@/modules/access/workspace-profile";
import { fallbackSenderEmail, listBrands, withCompanyName } from "@/modules/brands/service";
import { getSettings } from "@/modules/settings/registry";
import { signInDoors } from "@/modules/auth/sign-in-doors";
import { Avatar } from "@brand/react/Avatar";
import { Badge, Field, Input } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import { Popup } from "@/components/popup";
import { CodefoxWordmark } from "@brand/react/Lockup";
import { SettingsPageHeader, SettingsRow, SettingsSection, SettingsStack } from "./components";
import { WorkspaceOptions } from "./workspace-options";
import { updateBrandAction } from "./actions";
import { CloseOnSave } from "./close-on-save";
import { ModuleSwitches } from "./module-switches";
import { SetupTransfer } from "./setup-transfer";
import { BusinessClockPopup } from "../business-clock";
import { SHORT_DAYS, weekInWords, workingHoursText } from "./working-hours";
import { closingPaperWord } from "@/modules/paper/kinds";
import { FALLBACK_WEEK_START, weekStartDay } from "@/common/week-start";

export const dynamic = "force-dynamic";

export default async function SettingsWorkspacePage() {
  const [user, storedBrands, profile, t, tp, tc, ts, tm, closingPaper] = await Promise.all([
    requireUser(),
    listBrands(db),
    workspaceProfile(),
    getTranslations("settings.workspace"),
    getTranslations("settings.pages"),
    getTranslations("common"),
    getTranslations("settings.setup"),
    getTranslations("settings.workspace.modules"),
    closingPaperWord(db),
    // Read for the business clock the rows below show (every settings read remembers what the instance stored).
    getSettings(db),
  ]);

  // With Codefox Admin connected the oldest brand is the company itself and its name is Admin's ("Set in Admin").
  const companyName = profile?.name ?? null;
  const companyUrl = companyName ? workspaceAdminUrl() : null;
  const brands = withCompanyName(storedBrands, companyName);
  const company = profile?.brand ?? null;
  const companyBrandUrl = company && (company.logoUrl || company.accent || company.paper) ? workspaceAdminUrl() : null;
  const isAdmin = user.role === "admin";
  const modules = OPTIONAL_MODULES.map((id) => ({ id, on: features.module(id) }));
  const hours = businessHours();
  const holidays = businessHolidays();
  const signInDomains = allowedEmailDomains();
  const ignoredDomains = ignoredEmailDomains();
  // Connected to Codefox Admin, mail and sign-in are the server's, set up once for every product and shown there:
  // their rows give way to one pointer (a setting has one home). Null on a Fennec running alone, which keeps them.
  const setupUrl = serverSetupUrl();

  return (
    <div>
      <SettingsPageHeader
        icon={Settings2}
        title={tp("workspaceTitle")}
        description={tp("workspaceDescription")}
      />

      <SettingsStack>
        {/* Each brand a row with its sender, edited in a dialog by an admin;
            a member reads the same row without the pencil. */}
        <SettingsSection title={t("brands")} description={t("brandsSubtitle")} flush>
          <ul className="divide-y divide-border/60">
            {brands.map((brand, index) => (
              <li key={brand.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
                <Avatar name={brand.name} size="md" />
                <div className="min-w-0 flex-1 basis-56">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-semibold">{brand.name}</span>
                    <Badge tone="outline" className="max-w-32 truncate">{brand.slug}</Badge>
                    {index === 0 && companyUrl ? (
                      <a href={companyUrl} className="shrink-0 text-xs text-muted-foreground underline">{t("setInAdmin")}</a>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {brand.fromEmail ? `${brand.fromName ? `${brand.fromName} · ` : ""}${brand.fromEmail}` : t("noSender", { email: fallbackSenderEmail() })}
                  </p>
                </div>
                {features.corsacPaper() ? (
                  <p className="min-w-0 basis-56 truncate text-xs text-muted-foreground">
                    {brand.signatoryName
                      ? `${t("signatoryName")} ${brand.signatoryName}${brand.signatoryTitle ? `, ${brand.signatoryTitle}` : ""}`
                      : t("noSignatory")}
                  </p>
                ) : null}
                {isAdmin ? (
                  <Popup
                    icon={<Pencil className="size-3.5" aria-hidden />}
                    label={tc("edit")}
                    title={t("editBrand", { name: brand.name })}
                    description={t("editBrandHint")}
                  >
                    <form action={updateBrandAction} className="grid gap-4 sm:grid-cols-2">
                      <input type="hidden" name="brandId" value={brand.id} />
                      {index === 0 && companyUrl ? null : (
                        <Field label={t("brandName")}>
                          <Input name="name" defaultValue={brand.name} placeholder="Acme LLC" />
                        </Field>
                      )}
                      <Field label={t("senderName")}>
                        <Input name="fromName" defaultValue={brand.fromName ?? ""} placeholder="Acme Sales" />
                      </Field>
                      <div className="sm:col-span-2">
                        <Field label={t("senderEmailLabel")}>
                          <Input name="fromEmail" defaultValue={brand.fromEmail ?? ""} placeholder={t("senderEmail")} />
                        </Field>
                      </div>
                      {/* Who signs prepared paper for this brand. Only with the
                          paper feature on — a signatory nothing reads is a field
                          somebody fills in for no reason. */}
                      {features.corsacPaper() ? (
                        <>
                          <Field label={t("signatoryName")}>
                            <Input name="signatoryName" defaultValue={brand.signatoryName ?? ""} placeholder="Jane Smith" />
                          </Field>
                          <Field label={t("signatoryTitle")}>
                            <Input name="signatoryTitle" defaultValue={brand.signatoryTitle ?? ""} placeholder="Managing Director" />
                          </Field>
                          <div className="sm:col-span-2">
                            <Field label={t("signatoryEmail")}>
                              <Input
                                name="signatoryEmail"
                                type="email"
                                // The server's own rule, so a refusal is caught here
                                // rather than as an error page after Save.
                                pattern="[^\s@]+@[^\s@]+\.[^\s@]+"
                                defaultValue={brand.signatoryEmail ?? ""}
                                placeholder="jane@acme.example"
                              />
                            </Field>
                          </div>
                        </>
                      ) : null}
                      <ModalFooter label={t("saveBrand")} className="sm:col-span-2" />
                      <CloseOnSave />
                    </form>
                  </Popup>
                ) : null}
              </li>
            ))}
          </ul>
          {/* Connected to Codefox Admin, every quote wears the company's colour and paper size, and its logo under a
              brand with none of its own (`modules/proposals/quote-brand.ts`); they are edited there, never here. */}
          {companyBrandUrl ? (
            <p className="border-t border-border/60 px-5 py-3 text-xs leading-relaxed text-muted-foreground">
              {t("companyBrand")} <a href={companyBrandUrl} className="underline">{t("setInAdmin")}</a>
            </p>
          ) : null}
        </SettingsSection>

        {/* What this instance was configured as at install time. Read-only on
            purpose: every value here decides stored data — the dialling region
            is part of each contact's dedup key, the timezone is baked into
            stored due dates — so they change in the environment and a deploy, not in a
            browser, and changing two of them wants a re-derivation script run
            afterwards. Shown because "configurable" is worth nothing if nobody
            can see what it was configured as. */}
        <SettingsSection
          title="Instance configuration"
          description="Set in the environment at install time, except the business clock, which a manager sets here. These decide stored data, not presentation."
        >
          <div className="divide-y divide-border">
            {setupUrl ? null : (
              <SettingsRow
                icon={Mail}
                title={t("resend")}
                description={t("resendDetail")}
                status={features.email() ? <Badge tone="good">{tc("configured")}</Badge> : undefined}
                actions={features.email() ? undefined : <Badge tone="warning" className="h-auto max-w-full whitespace-normal text-left leading-relaxed">{t("resendUnset")}</Badge>}
              />
            )}
            <SettingsRow
              icon={Phone}
              title="Dialling region"
              description="The country a bare national phone number is read as; changing it means re-deriving existing contacts."
              status={<Badge tone="neutral">{phoneRegion().code}</Badge>}
              actions={isAdmin && !process.env.PHONE_REGION?.trim() ? <BusinessClockPopup label="Change" /> : undefined}
            />
            <SettingsRow
              icon={Globe2}
              title="Business timezone"
              description="The clock the working day, the reply-within-one-business-day SLA and the nightly jobs run on."
              status={<Badge tone="neutral">{businessTimeZone()}</Badge>}
              actions={isAdmin && !process.env.BUSINESS_TIMEZONE?.trim() ? <BusinessClockPopup label="Change" /> : undefined}
            />
            <SettingsRow
              icon={Clock3}
              title="Working hours"
              description={workingHoursText({
                missedCalls: features.cloudtalkWebhook(),
                documentViews: features.corsacActivity(),
                signedPaper: (features.corsac() || features.corsacPaper()) && closingPaper,
                preparedPaper: features.corsacPaper(),
              })}
              status={<Badge tone="neutral">{`${weekInWords(businessWeek())} ${hours.start}–${hours.end}`}{weekStartDay() === FALLBACK_WEEK_START ? "" : `, weeks from ${SHORT_DAYS[weekStartDay()]}`}</Badge>}
              actions={isAdmin && !(process.env.BUSINESS_WEEK?.trim() && process.env.BUSINESS_HOURS?.trim() && process.env.BUSINESS_WEEK_START?.trim()) ? <BusinessClockPopup label="Change" /> : undefined}
            />
            <SettingsRow
              icon={CalendarOff}
              title="Public holidays"
              description="Dates the business is closed on. Each is skipped like a day off the working week: no SLA or business-day deadline lands on it, no sequence step sends, and the working-hours pop-ups wait. Dates do not recur, so list each year's."
              status={
                holidays.length === 0 ? (
                  <Badge tone="neutral">none</Badge>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {holidays.map((d) => (
                      <Badge key={d} tone="neutral">
                        {d}
                      </Badge>
                    ))}
                  </div>
                )
              }
              actions={isAdmin && !process.env.BUSINESS_HOLIDAYS?.trim() ? <BusinessClockPopup label="Change" /> : undefined}
            />
            {/* Who joins by domain only while Google's or Microsoft's door is
                open, as on Settings, Organization and in list_settings: under
                Foxden Admin, Admin admits on its own grant. */}
            {setupUrl ? null : (
              <SettingsRow
                icon={AtSign}
                title="Sign-in domains"
                description={
                  signInDoors().google || signInDoors().entra
                    ? "Whose Google and Microsoft accounts join by their domain, and which mail the mailbox sync counts as internal. Public mail domains such as gmail.com never count, even listed. Not set, nobody joins by domain; invited people, existing members and the first owner (SEED_OWNER_EMAIL) still sign in. Off the listed domains, those people sign in with Google only from a Google Workspace account or a Gmail address. Microsoft sign-in also admits a directory listed on ENTRA_ALLOWED_TENANTS outright."
                    : `Which mail the mailbox sync counts as internal, and who counts as a colleague. Public mail domains such as gmail.com never count, even listed. Nobody joins by domain ${signInDoors().codefox ? "while CODEFOX_AUTH_ISSUER is set: Foxden Admin admits on its own grant" : "while Google and Microsoft sign-in are off"}.`
                }
                status={
                  signInDomains.length === 0 && ignoredDomains.length === 0 ? (
                    <Badge tone="warning">not set</Badge>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {signInDomains.map((d) => (
                        <Badge key={d} tone="neutral">
                          {d}
                        </Badge>
                      ))}
                      {/* Listed in ALLOWED_EMAIL_DOMAINS but dropped: said here,
                          once, rather than in a log line on every sign-in. */}
                      {ignoredDomains.map((d) => (
                        <Badge key={d} tone="warning">
                          {d} ignored
                        </Badge>
                      ))}
                    </div>
                  )
                }
              />
            )}
          </div>
        </SettingsSection>

        {isAdmin ? <WorkspaceOptions /> : null}

        {/* #3023: which optional modules are on is the workspace's, switched here by a manager (`disabled_modules`,
            which set_setting writes too); a member reads the same list. */}
        <SettingsSection
          id="modules"
          title={tm("title")}
          description={tm("description")}
          flush={isAdmin}
        >
          {isAdmin ? (
            <ModuleSwitches modules={modules} />
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {modules.map(({ id, on }) => (
                <Badge key={id} tone={on ? "good" : "neutral"}>
                  {on ? tm(`${id}.name`) : `${tm(`${id}.name`)} off`}
                </Badge>
              ))}
            </div>
          )}
        </SettingsSection>

        {/* The instance's whole setup as one file (Day 5, PLAT-09): the workspace's own, and a manager's, as its
            actions are. It sat on Company, which is Admin's page while Admin is connected. */}
        {isAdmin ? (
          <SettingsSection id="setup" title={ts("title")} description={ts("description")}>
            <p className="mb-3 text-sm leading-relaxed text-muted-foreground">{ts("help")}</p>
            <SetupTransfer />
          </SettingsSection>
        ) : null}

        <footer className="mt-4 flex flex-col items-start gap-2 border-t border-border/60 pt-6">
          <CodefoxWordmark className="h-5" />
          {/* The mark is attribution — who made this — and stays. The line under
              it used to name Codefox's own legal entity, which reads as who
              OPERATES this instance and is false on every client's. It names the
              workspace instead, from the brand row the portal already speaks
              under, and says only the product's name where there is none. */}
          <p className="text-xs text-muted-foreground">
            {brands[0]?.name ? `Fennec CRM · ${brands[0].name}` : "Fennec CRM"}
          </p>
        </footer>
      </SettingsStack>
    </div>
  );
}
