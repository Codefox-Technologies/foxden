import type { Metadata } from "next";
import { OWNER_CHIP, ROLE_COPY } from "@codefox/shared/access";
import { signInDoors } from "@/lib/auth/codefox";
import { requirePageUser } from "@/lib/auth/require";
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
 * What your level lets you do, said to you. Never more than it does: a private or personal space is its people's
 * alone, so a manager is not told they see everyone's work.
 */
const WHAT_YOU_CAN_DO = {
  admin: "You set things up here for everyone and decide who is in. You open what is shared with members or with managers, and the spaces you are in.",
  member: "You work in the spaces you are in, and open what is shared with members.",
} as const;

/**
 * Settings, Account: who you are here (your name as colleagues see it, the address you sign in with and what you
 * can do) and your password. Everyone has it. Connected to Foxden Admin, a person's name and photo are edited once,
 * on Admin's profile page, and shown here as set there; alone, Library keeps its own name form. Signing in through
 * Foxden Admin, /login offers no password, so a person with none is not offered one to set; one who has a password
 * can still change it.
 */
export default async function AccountSettingsPage() {
  const user = await requirePageUser();
  const level = ROLE_COPY[user.role];
  const profile = profileUrl();
  const face = await accountFace({ email: user.email, name: user.name });
  const password = user.passwordHash !== null || !signInDoors().codefox;
  return (
    <SettingsFrame page="account" manage={user.role === "admin"}>
      <SettingsCard id="settings-account" title="You" subtitle="How colleagues see you on pages, comments and mentions." aside={<Chip tone="quiet">{face.owner ? OWNER_CHIP : level.label}</Chip>}>
        <div className="lib-stack lib-setting-body">
          {/* Your stored hue (den canon v9, 7.9), the one every other screen draws you in. */}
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

      {password && (
        <SettingsCard id="settings-password" title="Password" subtitle={user.passwordHash === null ? "You have none yet. Set one to sign in with your email and a password." : "What you sign in with, beside your email."}>
          <PasswordForm hasPassword={user.passwordHash !== null} />
        </SettingsCard>
      )}
    </SettingsFrame>
  );
}
