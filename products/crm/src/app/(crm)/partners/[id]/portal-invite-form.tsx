"use client";

import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { AlertCircle } from "lucide-react";
import { Field, Input, cx } from "@/components/ui";
import { CopyButton } from "@brand/react/copy";
import { ModalFooter } from "@/components/modal";
import { invitePartnerToPortalAction, type PortalInviteState } from "../portal-actions";

/**
 * Issue (or re-issue) a portal invite.
 *
 * The link comes back to the screen as well as going out by email, for two
 * reasons: email is not configured in local development, and an admin sitting
 * with a partner on a call should be able to read it out rather than wait for a
 * delivery. It is shown once and not stored anywhere we could show it again —
 * only its hash exists after this render.
 *
 * When the send fails, the copy says so plainly. "Invited" while the mail
 * bounced is the one outcome worth engineering against: the owner walks away
 * believing the partner has access.
 */
export function PortalInviteForm({
  partnerId,
  defaultEmail,
  defaultName,
  hasAccounts,
}: {
  partnerId: string;
  defaultEmail: string;
  defaultName: string;
  hasAccounts: boolean;
}) {
  const t = useTranslations("portal");
  const [state, action, pending] = useActionState<PortalInviteState, FormData>(
    invitePartnerToPortalAction,
    {},
    { inline: false },
  );

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="partnerId" value={partnerId} />
      <Field label={t("staff.inviteName")}>
        <Input name="name" defaultValue={state.typed?.name ?? defaultName} required maxLength={200} data-autofocus />
      </Field>
      <Field label={t("staff.inviteEmail")} hint={t("staff.inviteEmailHint")}>
        <Input name="email" type="email" defaultValue={state.typed?.email ?? defaultEmail} required maxLength={320} />
      </Field>

      {state.error ? (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-danger-200 bg-danger-50 px-3 py-2 text-xs leading-relaxed text-danger-700"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {t(`staff.errors.${state.error}`)}
        </p>
      ) : null}

      {state.link ? (
        // A callout like the record pages': green when the mail went, the warn
        // rule when it did not and the link is the admin's to pass on.
        <div
          role="status"
          className={cx(
            "space-y-2.5 rounded-xl border border-border border-l-2 bg-[var(--fx-surface)] px-4 py-3",
            state.emailed ? "border-l-[var(--fx-success)]" : "border-l-[var(--fx-warn)]",
          )}
        >
          <p className="text-sm leading-relaxed">
            {state.emailed
              ? t("staff.inviteSent", { email: state.email ?? "" })
              : t(state.mailOff ? "staff.inviteNoMail" : "staff.inviteNotSent")}
          </p>
          <div className="flex items-start gap-2 rounded-lg bg-[var(--fx-surface-tint)] px-3 py-2">
            <code className="min-w-0 flex-1 font-mono text-xs break-all text-muted-foreground">{state.link}</code>
            <CopyButton value={state.link} label={`Copy ${t("staff.inviteLinkLabel")}`} />
          </div>
        </div>
      ) : null}

      <ModalFooter label={hasAccounts ? t("staff.inviteAnother") : t("staff.invite")} pendingLabel={t("staff.inviting")} pending={pending} />
    </form>
  );
}
