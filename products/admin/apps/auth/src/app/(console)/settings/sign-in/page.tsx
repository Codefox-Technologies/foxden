import Link from "next/link";
import { SubmitButton } from "@brand/react/ActionForm";
import { Switch } from "@brand/react/Choice";
import { Chip, Input, buttonClass } from "@brand/react/controls";
import { FormActions } from "@brand/react/FormLayout";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { GoogleMark, Icon, MicrosoftMark } from "@brand/react/icons";
import { ReadOnlyNote } from "@brand/react/Notice";
import { saveSignInProvidersAction, updateOrgAction } from "@/app/(console)/actions";
import { ActionForm } from "@/components/action-form";
import { WorkspaceHeader } from "@/components/workspace";
import { DemoKeepsOff } from "@/components/server-actions-off";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { getOrg } from "@/modules/orgs/service";
import { signInChoices, signInSetup } from "@/modules/signin/doors";
import { isDemoVisitor, maySetUp } from "@/modules/signin/demo-door";

export const metadata = { title: "Sign-in" };
export const dynamic = "force-dynamic";

const PROVIDERS = [
  { key: "google", name: "Google", hint: "Shows “Continue with Google”.", mark: <GoogleMark size={18} />, connection: "/server/connections#google" },
  { key: "entra", name: "Microsoft", hint: "Shows “Continue with Microsoft”.", mark: <MicrosoftMark size={18} />, connection: "/server/connections#microsoft" },
] as const;

/**
 * How people get in, for Admin and every connected product at once, as two questions, each its own card and its own
 * Save: who may join by being on the company's domain, and which ways of signing in the sign-in page shows. Google's
 * and Microsoft's keys and the mail sender are shared by every product, so they are set on Connections; here the
 * Owner switches each provider on or off (`modules/signin/doors.ts`). A provider shows only when it is both set up
 * and on. The switch leads each card, then the text that goes with it.
 *
 * "Who can join" is one form on purpose: `updateOrgAction` reads the domain and the switch together, and an unticked
 * switch is a missing field, so splitting them would turn joining off whenever the domain was saved.
 */
export default async function SignInSettings() {
  const [admin, choices] = await Promise.all([requireAdmin(), signInChoices(db)]);
  const setup = signInSetup();
  const org = await getOrg(db, admin.orgId);
  // The playground's shared demo signs its visitor in by its own door, and shows how sign-in is set without changing it.
  const demo = isDemoVisitor(admin);
  const canWrite = maySetUp(admin);
  if (!org) return null;

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Sign-in" description="Who can join, and how people sign in." />
      <div className="admin-settings">
        {demo ? <DemoKeepsOff /> : !canWrite && <ReadOnlyNote>Only an Owner can change these.</ReadOnlyNote>}

        {canWrite ? (
          <ActionForm action={updateOrgAction} submitLabel="Save" hideSubmit>
            <input type="hidden" name="orgId" value={org.id} />
            <SettingsGroup title="Who can join">
              <SettingsRow
                dense
                icon={<Icon name="user-plus" />}
                label="Let anyone on this domain join"
                hint="They join without an invitation and start with no product access."
                control={<Switch id="signin-auto" name="autoProvision" defaultChecked={org.autoProvision} aria-label="Let anyone on this domain join" />}
              />
              <SettingsRow
                dense
                icon={<Icon name="at-sign" />}
                label="Company email domain"
                hint="For example, company.com. Blank means invitation only."
                control={<Input id="signin-domain" className="admin-row-input" name="domain" defaultValue={org.domain ?? ""} placeholder="company.com" autoComplete="off" autoCapitalize="none" spellCheck={false} />}
              />
              <FormActions className="admin-group-foot">
                <SubmitButton className={buttonClass({ variant: "primary", size: "sm" })} pendingLabel="Saving…">Save</SubmitButton>
              </FormActions>
            </SettingsGroup>
          </ActionForm>
        ) : (
          <SettingsGroup title="Who can join">
            <SettingsRow dense icon={<Icon name="user-plus" />} label="Anyone on the domain can join">{org.autoProvision ? "Yes" : "No"}</SettingsRow>
            <SettingsRow dense icon={<Icon name="at-sign" />} label="Company email domain">{org.domain ?? "Invitation only"}</SettingsRow>
          </SettingsGroup>
        )}

        {canWrite ? (
          <ActionForm action={saveSignInProvidersAction} submitLabel="Save" hideSubmit>
            <SettingsGroup id="sign-in" title="Ways to sign in">
              {PROVIDERS.map((provider) => (
                <SettingsRow
                  dense
                  key={provider.key}
                  icon={provider.mark}
                  label={provider.name}
                  hint={setup[provider.key] ? provider.hint : <>Off until set up. <Link className="admin-text-link" href={provider.connection}>Set up {provider.name} on Connections</Link>.</>}
                  control={setup[provider.key]
                    ? <Switch id={`signin-${provider.key}`} name={provider.key} defaultChecked={choices[provider.key]} aria-label={`Show ${provider.name} sign-in`} />
                    // A disabled box submits nothing: carry the stored choice so a Save here never changes it.
                    : <>{choices[provider.key] && <input type="hidden" name={provider.key} value="on" />}<Switch id={`signin-${provider.key}`} defaultChecked={false} disabled aria-label={`Show ${provider.name} sign-in, off until set up`} /></>}
                />
              ))}
              <SettingsRow dense icon={<Icon name="mail" />} label="Email link" hint="A one-time link by email. The way back in if a provider stops working.">
                <Chip tone={setup.email ? "success" : "neutral"}>{setup.email ? "Set up" : "Not set up"}</Chip>
              </SettingsRow>
              <FormActions className="admin-group-foot">
                <SubmitButton className={buttonClass({ variant: "primary", size: "sm" })} pendingLabel="Saving…">Save</SubmitButton>
              </FormActions>
            </SettingsGroup>
          </ActionForm>
        ) : (
          <SettingsGroup id="sign-in" title="Ways to sign in">
            {PROVIDERS.map((provider) => {
              const shown = setup[provider.key] && choices[provider.key];
              return (
                <SettingsRow dense key={provider.key} icon={provider.mark} label={provider.name}>
                  <Chip tone={shown ? "success" : "neutral"}>{shown ? "Shown" : setup[provider.key] ? "Switched off" : "Not set up"}</Chip>
                </SettingsRow>
              );
            })}
            <SettingsRow dense icon={<Icon name="mail" />} label="Email link">
              <Chip tone={setup.email ? "success" : "neutral"}>{setup.email ? "Set up" : "Not set up"}</Chip>
            </SettingsRow>
          </SettingsGroup>
        )}
      </div>
    </div>
  );
}
