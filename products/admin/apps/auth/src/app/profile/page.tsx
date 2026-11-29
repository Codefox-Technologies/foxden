import { buttonClass } from "@brand/react/controls";
import { ActionForm } from "@/components/action-form";
import { Field, Input, Notice } from "@/components/ui";
import { entraConfig, googleOidcConfig } from "@/config/env";
import { IDENTITY_NAME_MAX } from "@/modules/identities/service";
import { followSignInNameAction, removePhotoAction, saveNameAction, savePhotoAction } from "./actions";
import { PhotoField } from "./photo-field";
import { ProfileFrame, requireProfile } from "./frame";

export const metadata = { title: "Your profile" };
export const dynamic = "force-dynamic";

/**
 * The "You" tab of a person's profile (`frame.tsx`): the name and photo every connected product shows for them.
 *
 * Open to everybody who can sign in, not only the console's owners: it is outside the console's layout and its
 * guard, like `/connections`, and its actions act only on the signed-in person.
 */

/** What a return from a photo import says, by the code `lib/photo-import.ts` sends back. */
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

export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ from?: string; photo?: string }> }) {
  const params = await searchParams;
  const profile = await requireProfile("/profile", params.from);
  const outcome = params.photo ? PHOTO_OUTCOMES[params.photo] : undefined;
  const google = googleOidcConfig() !== null;
  const microsoft = entraConfig() !== null;

  return (
    <ProfileFrame profile={profile} tab="you" from={params.from}>
      <p className="text-sm text-muted-fg">Your name and photo in every Foxden app.</p>

      {outcome && <div className="mt-4"><Notice tone={outcome.tone}>{outcome.text}</Notice></div>}

      <section className="mt-6" aria-labelledby="profile-photo">
        <h2 id="profile-photo" className="text-sm font-semibold text-fg">Photo</h2>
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
