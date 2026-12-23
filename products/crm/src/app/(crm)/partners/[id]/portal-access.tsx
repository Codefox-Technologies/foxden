import { getTranslations } from "next-intl/server";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { RowActions } from "@brand/react/RowActions";
import { Badge, formatDate } from "@/components/ui";
import { Popup } from "@/components/popup";
import { RecordCard } from "@/components/record/parts";
import { db } from "@/db/client";
import { getSettings } from "@/modules/settings/registry";
import { PortalLinesSetting } from "../../card-setting";
import { listBrands } from "@/modules/brands/service";
import { portalColour } from "@/modules/portal/accent";
import { PortalLogoForm } from "./portal-logo-form";
import { Image as ImageIcon } from "lucide-react";
import type { PortalAccount } from "@/modules/partners/portal-accounts";
import { setPortalAccessAction } from "../portal-actions";
import { PortalInviteForm } from "./portal-invite-form";

/**
 * Portal access for one partner, on the partner detail page (PRD P-6).
 *
 * Rendered only for admins and only for referral partners — the two gates
 * Bastian asked for, and the two the sign-in itself enforces anyway. A delivery
 * partner shown an invite button would be shown a way to create a login that
 * `partnerIsAdmissible` refuses on use.
 *
 * Revoking asks first and takes effect on the partner's next request, because
 * `setPortalAccountDisabled` deletes their sessions rather than waiting for a
 * cookie to lapse. Inviting opens in a dialog, which stays open on success to
 * show the link once.
 */
const STATE_TONE = {
  active: "good",
  invited: "warning",
  invite_expired: "neutral",
  disabled: "serious",
} as const;

export async function PortalAccessCard({
  partnerId,
  active,
  accounts,
  defaultEmail,
  defaultName,
}: {
  partnerId: string;
  /** Whether the partnership is Active: nobody is let in before, so the dialog says that instead of asking for a name. */
  active: boolean;
  accounts: PortalAccount[];
  defaultEmail: string | null;
  defaultName: string | null;
}) {
  const t = await getTranslations("portal");
  const tc = await getTranslations("common");
  const [settings, [owner]] = await Promise.all([getSettings(db), listBrands(db)]);
  // The brand's own colour, and whether it reads well enough for the portal to wear it (PART-15).
  const colour = await portalColour(owner);
  const inviteLabel = accounts.length > 0 ? t("staff.inviteAnother") : t("staff.invite");

  return (
    <RecordCard
      id="portal"
      title={t("staff.title")}
      head={
        <>
        {/* What the portal flags, for every partner (PART-13, the configuration plan's Day 6). */}
        <PortalLinesSetting closingSoonDays={settings.portalClosingSoonDays} stalledDays={settings.portalStalledDays} />
        {/* The portal's own logo instead of Fennec's fox (PART-15). */}
        <Popup variant="icon" icon={<ImageIcon className="size-3.5" aria-hidden />} ariaLabel="Change the portal's logo" title="The portal's logo" description="What a partner sees at the top of the portal's sign-in screen, beside your name.">
          <PortalLogoForm
            logoUrl={owner?.logoUrl ?? null}
            colour={
              colour.colour ? (
                <p className="flex items-center gap-2 text-sm" data-portal-colour={colour.used ? "used" : "too-light"}>
                  {/* The brand's own colour, drawn as data rather than a token: it is the client's. */}
                  <span className="size-4 shrink-0 rounded-full border border-border" style={{ background: colour.colour }} aria-hidden />
                  <span>{colour.used ? t("staff.colourUsed") : t("staff.colourTooLight")}</span>
                </p>
              ) : undefined
            }
          />
        </Popup>
        <Popup variant="link" label={inviteLabel} title={inviteLabel} description={t("staff.subtitle")}>
          {active ? (
            <PortalInviteForm
              partnerId={partnerId}
              defaultEmail={defaultEmail ?? ""}
              defaultName={defaultName ?? ""}
              hasAccounts={accounts.length > 0}
            />
          ) : (
            <p className="text-sm leading-relaxed">{t("staff.errors.partner_not_active")}</p>
          )}
        </Popup>
        </>
      }
    >
      {accounts.length > 0 ? (
        <ul className="divide-y divide-border/60">
          {accounts.map((account) => (
            <li key={account.id} className="flex items-center gap-3 px-5 py-3">
              <Avatar name={account.name} hue={personHue(account.id)} person={account.id} size="md" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{account.name}</p>
                <p className="truncate text-xs text-muted-foreground">{account.email}</p>
                <p className="mt-0.5 truncate text-xs text-muted-foreground/80">
                  {account.state === "active"
                    ? account.lastLoginAt
                      ? t("staff.lastSignedIn", { date: formatDate(account.lastLoginAt) })
                      : t("staff.neverSignedIn")
                    : account.state === "invited"
                      ? t("staff.inviteExpires", { date: formatDate(account.inviteExpiresAt) })
                      : account.state === "invite_expired"
                        ? t("staff.inviteExpired")
                        : t("staff.revoked")}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Badge tone={STATE_TONE[account.state]}>{t(`staff.states.${account.state}`)}</Badge>
                <RowActions
                  label={tc("rowActions", { name: account.name })}
                  actions={[
                    account.state === "disabled"
                      ? {
                          label: t("staff.restore"),
                          run: setPortalAccessAction.bind(null, partnerId, account.id, false),
                        }
                      : {
                          label: t("staff.revoke"),
                          tone: "danger",
                          run: setPortalAccessAction.bind(null, partnerId, account.id, true),
                          confirm: {
                            title: t("staff.revokeConfirmTitle", { name: account.name }),
                            message: t("staff.revokeConfirm"),
                            confirmLabel: t("staff.revoke"),
                          },
                        },
                  ]}
                />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-5 py-4 text-sm text-muted-foreground">{t("staff.noAccounts")}</p>
      )}
    </RecordCard>
  );
}
