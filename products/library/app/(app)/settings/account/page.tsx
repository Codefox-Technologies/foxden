import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { OWNER_CHIP, ROLE_COPY } from "@codefox/shared/access";
import { requirePageUser } from "@/lib/auth/require";
import { accountInAdmin } from "@/lib/settings/account";
import { accountFace, profileUrl } from "@/lib/settings/workspace";
import { NameForm, PasswordForm } from "@/components/people/PeopleForms";
import { Person } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { Facts } from "@/packages/brand/react/Frame";
import { hueFor } from "@/packages/brand/react/person-hues";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "Account" };

/**
 * Never more than the level does: a private or personal space is its people's alone, so a manager is not
 * told they see everyone's work.
 */
const WHAT_YOU_CAN_DO = {
  admin: "You set things up here for everyone and decide who is in. You open what is shared with members or with managers, and the spaces you are in.",
  member: "You work in the spaces you are in, and open what is shared with members.",
} as const;

/**
 * Connected to Foxden Admin, the name and photo are edited there, so this address leads to Admin unless
 * the person still has a Library password to change.
 */
export default async function AccountSettingsPage() {
  const user = await requirePageUser();
  const level = ROLE_COPY[user.role];
  const profile = profileUrl();
  if (profile && accountInAdmin(user)) redirect(profile);
  const face = await accountFace({ email: user.email, name: user.name });
  return (
    <SettingsFrame page="account" manage={user.role === "admin"}>
      <SettingsCard id="settings-account" title="You" subtitle="How colleagues see you on pages, comments and mentions." aside={<Chip tone="quiet">{face.owner ? OWNER_CHIP : level.label}</Chip>}>
        <div className="lib-stack lib-setting-body">
          <Person name={face.name ?? user.name} image={face.image} detail={user.email} hue={hueFor(user.id)} />
          {profile ? (
            <p>
              Your name and photo are set in Admin, the same in every product. <a className="fx-link" href={profile}>Change them on your profile</a>.
            </p>
          ) : (
            <NameForm name={user.name} />
          )}
          <Facts items={[{ label: "Email", value: user.email }, { label: "What you can do", value: `${level.label}. ${WHAT_YOU_CAN_DO[user.role]}` }]} />
        </div>
      </SettingsCard>

      <SettingsCard id="settings-password" title="Password" subtitle={user.passwordHash === null ? "You have none yet. Set one to sign in with your email and a password." : "What you sign in with, beside your email."}>
        <PasswordForm hasPassword={user.passwordHash !== null} />
      </SettingsCard>
    </SettingsFrame>
  );
}
