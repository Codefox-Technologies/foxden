import { Chip, buttonClass } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { Alert } from "@brand/react/Notice";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Icon } from "@brand/react/icons";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { APP_IDS } from "@codefox/shared/contracts/events.ts";
import { ActionForm } from "@/components/action-form";
import { OwnerNames } from "@/components/owner-names";
import { SuiteHead } from "@brand/react/SuiteHead";
import { Field, Input, Notice } from "@/components/ui";
import { entraConfig, googleOidcConfig } from "@/config/env";
import { db } from "@/db/client";
import { installedProducts } from "@/lib/configured-apps";
import { levelLabel, levelTone } from "@/lib/access-words";
import { productName } from "@/lib/workspace-products";
import { canAskFor } from "@/modules/access-asks/service";
import { activeOwners, grantsForIdentity } from "@/modules/grants/service";
import { IDENTITY_NAME_MAX } from "@/modules/identities/service";
import { askForAppAction, followSignInNameAction, removePhotoAction, saveNameAction, savePhotoAction } from "./actions";
import { PhotoField } from "./photo-field";
import { ProfileFrame, requireProfile, withFrom } from "./frame";

export const metadata = { title: "Your profile" };
export const dynamic = "force-dynamic";

/**
 * Open to everybody who can sign in, so it is outside the console's layout and guard, and its actions act only
 * on the signed-in person. Levels are said in `access-words.ts`'s words, never a stored role.
 */

const PHOTO_OUTCOMES: Record<string, { tone: "good" | "bad" | "warn"; text: string }> = {
  imported: { tone: "good", text: "Photo imported. Every connected product shows it within a minute." },
  none: { tone: "warn", text: "That account has no photo to import." },
  cancelled: { tone: "warn", text: "Nothing was imported." },
  no_consent: { tone: "warn", text: "Microsoft did not allow reading the photo. Try again and accept the request." },
  not_configured: { tone: "bad", text: "That kind of account is not set up on this server." },
  signed_out: { tone: "bad", text: "Your session changed while importing. Try again." },
  photo_too_large: { tone: "bad", text: "That photo is larger than 256 KB." },
  bad_photo: { tone: "bad", text: "That photo is not a PNG, JPEG or WebP image." },
  photo_unreachable: { tone: "bad", text: "The photo could not be fetched. Try again in a moment." },
  failed: { tone: "bad", text: "The photo could not be imported. Try again, or upload one instead." },
};

export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ from?: string; photo?: string; ask?: string }> }) {
  const params = await searchParams;
  const profile = await requireProfile(params.ask ? `/profile?ask=${encodeURIComponent(params.ask)}` : "/profile", params.from);
  const outcome = params.photo ? PHOTO_OUTCOMES[params.photo] : undefined;
  const grants = (await grantsForIdentity(db, profile.identityId)).filter((grant) => APP_IDS.includes(grant.app));
  // Only while they still do not have it.
  const wanted = installedProducts().find((app) => app === params.ask);
  const ask = wanted && (await canAskFor(db, profile.identityId, wanted)) ? wanted : null;
  const owners = ask ? await activeOwners(db) : [];
  const google = googleOidcConfig() !== null;
  const microsoft = entraConfig() !== null;

  return (
    <ProfileFrame profile={profile} from={params.from}>
      {outcome && <div className="mt-4"><Notice tone={outcome.tone}>{outcome.text}</Notice></div>}

      {ask && (
        <Alert className="mb-6" tone="info" title={`You do not have ${productName(ask)} yet`}>
          <p className="mb-3">An Owner gives it: <OwnerNames owners={owners} />.</p>
          <ActionForm action={askForAppAction} submitLabel="Ask for it" tone="primary" size="sm">
            <input type="hidden" name="app" value={ask} />
          </ActionForm>
        </Alert>
      )}

      <SettingsGroup title="Your products" description={grants.length > 0 ? "An Owner of your company sets your level in each." : undefined}>
        {grants.length === 0 && <EmptyState bare>You have no products yet. Ask an Owner of your company for access.</EmptyState>}
        {grants.map((grant) => (
          <SettingsRow
            key={grant.app}
            dense
            href={grant.app === "management" ? "/" : originFor(grant.app, process.env) ?? undefined}
            icon={<SuiteHead app={grant.app} tile size={24} />}
            label={productName(grant.app)}
          >
            <Chip tone={levelTone(grant.app, grant.role)}>{levelLabel(grant.app, grant.role)}</Chip>
          </SettingsRow>
        ))}
        <SettingsRow dense href={withFrom("/profile/notifications", params.from)} icon={<Icon name="bell" />} label="Notifications" />
        <SettingsRow dense href={withFrom("/connections", params.from)} icon={<Icon name="plug" />} label="Your assistant connections" />
        <SettingsRow dense href={withFrom("/waiting", params.from)} icon={<Icon name="clock" />} label="Waiting for your OK" />
      </SettingsGroup>

      <section className="mt-6" aria-labelledby="profile-photo">
        <h2 id="profile-photo" className="text-sm font-semibold text-fg">Photo</h2>
        <p className="mt-1 text-sm text-muted-fg">Your name and photo show in every product.</p>
        <ActionForm action={savePhotoAction} submitLabel="Save photo" tone="primary" size="sm">
          <PhotoField key={profile.photoUrl ?? "none"} current={profile.photoUrl} />
        </ActionForm>
        {(google || microsoft) && (
          <div className="mt-3 flex flex-wrap gap-2">
            {google && <a className={buttonClass({ variant: "secondary", size: "sm" })} href="/api/profile/photo/google">Import from Google</a>}
            {microsoft && <a className={buttonClass({ variant: "secondary", size: "sm" })} href="/api/profile/photo/microsoft">Import from Microsoft</a>}
          </div>
        )}
        {profile.photoUrl && (
          <div className="mt-3">
            <ActionForm action={removePhotoAction} submitLabel="Remove photo" tone="ghost" size="sm" inline>
              {null}
            </ActionForm>
          </div>
        )}
      </section>

      <section className="mt-6" aria-labelledby="profile-name">
        <h2 id="profile-name" className="text-sm font-semibold text-fg">Name</h2>
        <ActionForm action={saveNameAction} submitLabel="Save name" tone="primary" size="sm">
          <Field label="Shown as" hint={profile.nameChosen ? "You chose this name. Signing in with Google or Microsoft leaves it as it is." : "Until you change it, this follows your Google or Microsoft account."}>
            <Input name="name" defaultValue={profile.name ?? ""} maxLength={IDENTITY_NAME_MAX} required autoComplete="name" placeholder="Your name" />
          </Field>
        </ActionForm>
        {profile.nameChosen && (google || microsoft) && (
          <div className="mt-2">
            <ActionForm action={followSignInNameAction} submitLabel="Use the name from my account instead" tone="ghost" size="sm" inline>
              {null}
            </ActionForm>
          </div>
        )}
      </section>

      <section className="mt-6" aria-labelledby="profile-email">
        <h2 id="profile-email" className="text-sm font-semibold text-fg">Email</h2>
        <p className="mt-1 text-sm text-muted-fg">{profile.email}. It is how you sign in, so it is changed by your company, not here.</p>
      </section>
    </ProfileFrame>
  );
}
