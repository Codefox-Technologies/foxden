"use client";

import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { MEMBERSHIP_COPY, ROLES, ROLE_COPY } from "@codefox/shared/access";
import { Field } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import { inviteMemberAction } from "../actions";
import { Select } from "@brand/react/controls";
import type { SignInDoor } from "@/modules/auth/sign-in-doors";

/**
 * Invite a teammate, with their role decided now, in the Invite someone
 * dialog. It stays open once sent, to hand over the link.
 *
 * Fennec sends no account mail of its own, so the sign-in link comes back here
 * and the admin sends it however they already talk to the person — the same
 * honest shape Arctic uses. Saying so beats implying an email went out that
 * never will.
 *
 * The link is the plain `/login` page (with no provider, the invitation's own
 * `/invite/<token>`, see `INVITE_HOW.none`): the invitation is claimed by EMAIL on
 * first Google sign-in (`claimInviteForEmail`), never by a token in the URL, so
 * the one thing the invited person has to get right is signing in with the
 * address they were invited at. The success block says exactly that — it used
 * to hand over a `/signin?invite=…` URL that 404'd and whose token nothing read.
 */
/**
 * How the invited person gets in, by the doors this instance has
 * (`signInDoor`). With none, the link is the invitation's own
 * (`/invite/<token>`, FNC-508), where they set a password: the password form
 * takes only an account that already exists (Meridian Events).
 */
export const INVITE_HOW: Record<SignInDoor, string> = {
  google: "Send them this link: they sign in with Google using the address you invited, and land as the role you chose.",
  entra: "Send them this link: they sign in with Microsoft using the address you invited, and land as the role you chose.",
  both: "Send them this link: they sign in with Google or Microsoft using the address you invited, and land as the role you chose.",
  codefox: "Send them this link: they continue with {name} using the address you invited, and land as the role you chose.",
  none: "Send them this link: they set their name and a password from it, and land as the role you chose. It works once, for 14 days.",
};

export function InviteMemberForm({ door, name = "" }: { door: SignInDoor; name?: string }) {
  const [state, formAction, pending] = useActionState(inviteMemberAction, {});
  const t = useTranslations("settings.team");

  return (
    <form action={formAction} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <Field label={MEMBERSHIP_COPY.inviteEmailLabel}>
          <input type="email" name="email" required autoComplete="off" className="fx-input" />
        </Field>
        <Field label={MEMBERSHIP_COPY.inviteRoleLabel}>
          <Select name="role" defaultValue="member">
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_COPY[r].label}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {state.link ? (
        <div className="rounded-xl border border-border border-l-2 border-l-[var(--fx-success)] px-4 py-3">
          <p className="text-xs font-semibold text-muted-foreground">
            {/* Not `MEMBERSHIP_COPY.inviteSent`: Fennec sends no mail, so nothing was sent (as the dialog's blurb says). */}
            {t("inviteReady")} {INVITE_HOW[door].replace("{name}", name)}
          </p>
          {/* Read-only rather than a copy button: an input the admin can select
              from works without clipboard permissions in every browser and over
              plain HTTP. */}
          <input
            readOnly
            value={state.link}
            onFocus={(e) => e.currentTarget.select()}
            className="fx-input fx-input-sm mt-2 w-full font-mono"
          />
        </div>
      ) : null}

      <ModalFooter label={MEMBERSHIP_COPY.inviteSubmit} pendingLabel="Sending…" pending={pending} error={state.error} />
    </form>
  );
}
