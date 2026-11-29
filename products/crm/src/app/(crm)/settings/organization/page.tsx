import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowUpRight, Building2 } from "lucide-react";
import { count } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { ORGANIZATION_COPY } from "@codefox/shared/access";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { allowedEmailDomains, ignoredEmailDomains } from "@/config/env";
import { requireAdmin } from "@/lib/session";
import { portalOwnerName } from "@/lib/portal-brand";
import { settingsInAdmin } from "@/modules/access/in-admin";
import { listPendingInvites } from "@/modules/auth/members";
import { workplaceJoin } from "@/modules/auth/sign-in-doors";
import { Badge } from "@/components/ui";
import { SettingsMetrics, SettingsPageHeader, SettingsSection, SettingsStack } from "../components";

export const dynamic = "force-dynamic";

/**
 * The workspace's identity, on a Fennec running alone. Connected to Codefox
 * Admin, the company's name and brand are set there, once for every product,
 * so there is no Company page here (a setting has one home) and this address
 * leads to Admin's.
 *
 * All three products show these fields in this order — that is what
 * `ACCESS_SETTINGS_IA` fixes. What each can EDIT differs honestly. Fennec is a
 * single-workspace deployment: the domains that may sign in come from
 * `ALLOWED_EMAIL_DOMAINS`, and the member count is a query. Both are facts, so
 * both are shown as facts rather than as disabled inputs that would imply a
 * permission problem.
 *
 * Fennec has no default-sharing control, and that absence is deliberate rather
 * than missing: its records are visible to every member by design. The Sharing
 * page says so in the suite's own words instead of leaving a reader to guess.
 */
export default async function OrganizationSettingsPage() {
  await requireAdmin();
  const inAdmin = settingsInAdmin().company;
  if (inAdmin) redirect(inAdmin);
  // `count(column)` counts the non-nulls, so one pass answers both halves of
  // the roster; the page used to report only the active half, as one bare
  // number in a definition list.
  const [[tally], invites, name, t] = await Promise.all([
    db.select({ all: count(), disabled: count(users.disabledAt) }).from(users),
    listPendingInvites(db),
    // The brand the instance was set up with, renamed in Settings → Workspace:
    // Fennec's own organization name.
    portalOwnerName(),
    getTranslations("settings.organization"),
  ]);
  const disabled = tally?.disabled ?? 0;
  const active = (tally?.all ?? 0) - disabled;
  const domains = allowedEmailDomains();
  const ignoredDomains = ignoredEmailDomains();
  const join = workplaceJoin();

  return (
    <div>
      <SettingsPageHeader
        icon={Building2}
        title={ORGANIZATION_COPY.title}
        description={ORGANIZATION_COPY.blurb}
      />

      <SettingsMetrics
        label={ORGANIZATION_COPY.title}
        items={[
          { key: "active", label: ORGANIZATION_COPY.memberCountLabel, value: active, href: "/settings/people?status=active" },
          { key: "disabled", label: "Disabled", value: disabled, href: "/settings/people?status=deactivated", warn: disabled > 0 },
          { key: "invites", label: "Pending invites", value: invites.length, href: "/settings/people#invites", warn: invites.length > 0 },
        ]}
      />

      <SettingsStack>
        <SettingsSection title={ORGANIZATION_COPY.title} description="Its name, and the domains its team's addresses use." flush>
          <dl className="divide-y divide-border/60 px-5 py-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
              <dt className="text-xs text-muted-foreground">{ORGANIZATION_COPY.nameLabel}</dt>
              <dd className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm font-medium">
                {name ? (
                  <>
                    <span className="text-foreground">{name}</span>
                    <Link href="/settings" className="inline-flex items-center gap-0.5 text-xs font-medium text-accent-700 hover:underline">
                      {t("rename")}
                      <ArrowUpRight className="size-3" aria-hidden />
                    </Link>
                  </>
                ) : (
                  <Badge tone="warning">not set</Badge>
                )}
              </dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
              <dt className="text-xs text-muted-foreground">{ORGANIZATION_COPY.domainLabel}</dt>
              <dd className="flex flex-wrap justify-end gap-1.5">
                {domains.length > 0 || ignoredDomains.length > 0 ? (
                  <>
                    {domains.map((domain) => (
                      // The workspace screen already draws this same list as chips;
                      // a comma-joined mono string was the one place it did not.
                      <Badge key={domain} tone="neutral">
                        {domain}
                      </Badge>
                    ))}
                    {/* A public mail domain that was listed but dropped, flagged
                        the same way the workspace screen flags it. */}
                    {ignoredDomains.map((domain) => (
                      <Badge key={domain} tone="warning">
                        {domain} ignored
                      </Badge>
                    ))}
                  </>
                ) : (
                  // As on the workspace screen: unset admits nobody by domain
                  // through Google, so it is a warning rather than an empty cell.
                  <Badge tone="warning">not set</Badge>
                )}
              </dd>
            </div>
            {/* Microsoft also admits a listed directory outright, so the
                directories sit beside the domains while its door is open. */}
            {join && join.tenants.length > 0 ? (
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
                <dt className="text-xs text-muted-foreground">{t("tenantsLabel")}</dt>
                <dd className="flex flex-wrap justify-end gap-1.5">
                  {join.tenants.map((tenant) => (
                    <Badge key={tenant} tone="neutral">
                      {tenant}
                    </Badge>
                  ))}
                </dd>
              </div>
            ) : null}
          </dl>
          <p className="border-t border-border/60 px-5 py-3 text-xs leading-relaxed text-muted-foreground">
            {/* The suite's line said people on the domain "can be invited". An
                invitation takes any address here; with Google's or Microsoft's
                door open the domain lets people in without one, which Settings,
                People says too, and an empty list lets in only the people the
                workspace already knows. With both doors shut, a domain admits nobody. */}
            {join ? t(domains.length > 0 ? "domainJoins" : "domainNone", { door: join.door }) : t("domainMarks")}
            {join && join.tenants.length > 0 ? ` ${t("tenantsJoin")}` : ""} Changing the list is a deployment change, not a setting.
          </p>
        </SettingsSection>
      </SettingsStack>
    </div>
  );
}
