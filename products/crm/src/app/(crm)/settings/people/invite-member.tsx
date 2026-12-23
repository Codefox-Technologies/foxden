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
 * Fennec sends no account mail, so the link comes back here for the admin to pass on, and the dialog must
 * never imply an email went out. The invitation is claimed by the EMAIL on first sign-in
 * (`claimInviteForEmail`), not by a token in the URL, so the person must sign in with the address they
 * were invited at.
 */
/**
 * By the doors this instance has (`signInDoor`). With none, the link is the invitation's own
 * (`/invite/<token>`), where they set a password: the password form takes only an account that already
 * exists.
 */
const INVITE_HOW: Record<SignInDoor, string> = {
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
            {/* Not `MEMBERSHIP_COPY.inviteSent`: Fennec sends no mail, so nothing was sent. */}
            {t("inviteReady")} {INVITE_HOW[door].replace("{name}", name)}
          </p>
          {/* A read-only input rather than a copy button: it works without clipboard permissions and over plain HTTP. */}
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
