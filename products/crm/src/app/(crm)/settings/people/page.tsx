import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { UserPlus, Users } from "lucide-react";
import { db } from "@/db/client";
import { centralDirectoryConfig } from "@/config/env";
import { requireAdmin } from "@/lib/session";
import { settingsInAdmin } from "@/modules/access/in-admin";
import { pageParam } from "@/lib/pager";
import {
  isRole,
  isRowLocked,
  MEMBER_STATUSES,
  MEMBERSHIP_COPY,
  ROLE_COPY,
  ROLES,
  STATUS_COPY,
  DIRECTORY_COPY,
} from "@codefox/shared/access";
import { listPendingInvites } from "@/modules/auth/members";
import { signInDoor, signInDoors, workplaceJoin } from "@/modules/auth/sign-in-doors";
import { passwordIsTheDoor } from "@/modules/auth/onboarding";
import { rolesDisagree, teamRoster, type RosterMember } from "@/modules/access/roster";
import { Badge, LinkButton, Pager, Table, Td, Th, formatDate } from "@/components/ui";
import { Popup } from "@/components/popup";
import { ListFilterBar } from "@/components/list-filter-bar";
import { FilterMenu } from "@brand/react/Filter";
import { Avatar, Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { EmptyState } from "@brand/react/feedback";
import { SettingsMetrics, SettingsPageHeader, SettingsSection, SettingsStack } from "../components";
import { RowActions } from "@brand/react/RowActions";
import { revokeInviteAction, setUserDisabledAction, setUserRoleAction, setUserSeesTeamAction } from "../actions";
import { InviteMemberForm } from "./invite-member";
import { signInName } from "@/lib/portal-brand";
import { getSettings } from "@/modules/settings/registry";
import { OutboundPostFormatsSetting } from "../../card-setting";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.trim().toLowerCase() : "";
  const role = isRole(params.role) ? params.role : undefined;
  const status = (MEMBER_STATUSES as readonly string[]).includes(String(params.status))
    ? (params.status as (typeof MEMBER_STATUSES)[number])
    : undefined;
  const page = pageParam(params.page);
  const filtered = Boolean(query || role || status);

  await requireAdmin();
  // Admin manages people (PEOPLE_MANAGED_BY=admin, FNC-497): there is no People page here (a setting has one
  // home), and this address leads to Admin's, as the menu does.
  const inAdmin = settingsInAdmin().people;
  if (inAdmin) redirect(inAdmin);

  const [t, tc, locale, roster, invites] = await Promise.all([
    getTranslations("settings.team"),
    getTranslations("common"),
    getLocale(),
    teamRoster(db),
    listPendingInvites(db),
  ]);

  // `teamRoster` reads the whole roster in one go — it has no filters and no
  // limit — so narrowing it here is over the COMPLETE set, not over a page of
  // it, and the counts below stay true. `isRowLocked` also needs every member
  // to know who the last admin is, which a partial read could not tell it.
  const matched = roster.filter((member) => {
    if (role && member.role !== role) return false;
    if (status && member.status !== status) return false;
    if (!query) return true;
    return `${member.name} ${member.email}`.toLowerCase().includes(query);
  });
  const users = matched.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  // Signed in through Admin: Admin's People page is the one place to invite.
  const directory = centralDirectoryConfig();
  const join = workplaceJoin();

  // People only: the company's agent has an account but is not a member.
  const people = roster.filter((m) => m.kind !== "agent").length;
  const agents = roster.length - people;
  const admins = roster.filter((m) => m.role === "admin").length;
  const deactivated = roster.filter((m) => m.status === "deactivated").length;

  return (
    <div>
      <SettingsPageHeader
        icon={Users}
        title={MEMBERSHIP_COPY.peopleTitle}
        description={directory ? DIRECTORY_COPY.blurb : MEMBERSHIP_COPY.peopleBlurb}
        actions={
          directory ? (
            <LinkButton href={directory.adminUrl} size="sm">
              {DIRECTORY_COPY.open}
            </LinkButton>
          ) : (
            /* Fennec had no way to invite anybody: a colleague appeared by
               signing in with Google and always landed as a member, because
               "promotion stays a deliberate act rather than a side effect of
               login". That reasoning is right — this is what makes it possible
               to honour, by moving the deliberate act to BEFORE the login.

               NOT `MEMBERSHIP_COPY.inviteBlurb`: the shared string says "They
               will get an email with a link to set up their account", which is
               true in Corsac and false here — Fennec sends no staff invite
               mail at all. Correcting the shared string is a three-product
               decision; this is the Fennec-side one. */
            <Popup
              variant="primary"
              size="default"
              icon={<UserPlus className="size-4" aria-hidden />}
              label={MEMBERSHIP_COPY.inviteTitle}
              title={MEMBERSHIP_COPY.inviteTitle}
              description={t("inviteBlurbNoMail")}
            >
              <InviteMemberForm door={signInDoor(signInDoors())} name={await signInName()} />
            </Popup>
          )
        }
      />

      <SettingsMetrics
        label="Head count"
        items={[
          { key: "members", label: MEMBERSHIP_COPY.membersTitle, value: people, href: "/settings/people", note: agents > 0 ? t("membersAgentNote", { count: agents }) : undefined },
          { key: "admins", label: ROLE_COPY.admin.label, value: admins, href: "/settings/people?role=admin" },
          {
            key: "deactivated",
            label: STATUS_COPY.deactivated.label,
            value: deactivated,
            href: "/settings/people?status=deactivated",
            warn: deactivated > 0,
          },
          { key: "invites", label: MEMBERSHIP_COPY.invitesTitle, value: invites.length, href: "#invites" },
        ]}
      />

      <SettingsStack>
        <SettingsSection
          title={MEMBERSHIP_COPY.membersTitle}
          // Who may let themselves in is this instance's own list: the line said
          // "anyone with a Codefox Workspace account" on every instance. With
          // Google's and Microsoft's doors closed, or nothing to join by (both
          // stay on for invited people), it names no domain. Microsoft admits by
          // domain as Google does, and also by a listed directory. In directory mode
          // the header already says who signs in and there is no invite form
          // here, so there is no subtitle.
          description={
            directory
              ? undefined
              : join && join.domains.length + join.tenants.length > 0
                ? t("accessSubtitle", {
                    door: join.door,
                    domains: join.domains.join(", ") || "none",
                    tenants: join.tenants.join(", ") || "none",
                  })
                : t("accessSubtitleInvite")
          }
          flush
        >
          <div className="px-5 pt-4">
            <ListFilterBar
              search={{ label: t("searchPeople"), value: typeof params.q === "string" ? params.q : undefined }}
              summary={filtered ? t("matched", { shown: matched.length, total: roster.length }) : null}
            >
              <FilterMenu
                submitOnChange
                label={tc("filter")}
                clearLabel={tc("clearFilters")}
                defaultValue={{ role: role ?? "", status: status ?? "" }}
                facets={[
                  {
                    name: "role",
                    label: t("filterRole"),
                    anyLabel: t("anyRole"),
                    options: ROLES.map((r) => ({ value: r, label: ROLE_COPY[r].label })),
                  },
                  {
                    name: "status",
                    label: t("filterStatus"),
                    anyLabel: t("anyStatus"),
                    options: MEMBER_STATUSES.map((v) => ({ value: v, label: STATUS_COPY[v].label })),
                  },
                ]}
              />
            </ListFilterBar>
          </div>

          {users.length === 0 ? (
            <div className="px-5 pb-5">
              <EmptyState
                filtered
                title={tc("noMatches")}
                hint={tc("noMatchesHint")}
                action={
                  <LinkButton href="/settings/people" size="sm">
                    {tc("clearFilters")}
                  </LinkButton>
                }
              />
            </div>
          ) : (
            <Table className="fx-table-stack table-fixed">
              <thead>
                <tr>
                  <Th>{MEMBERSHIP_COPY.columnPerson}</Th>
                  <Th className="w-[22%]">{MEMBERSHIP_COPY.columnRole}</Th>
                  <Th className="w-[14%]">{MEMBERSHIP_COPY.columnStatus}</Th>
                  <Th className="fx-col-secondary w-[14%]">{MEMBERSHIP_COPY.columnJoined}</Th>
                  <Th className="w-28">
                    <span className="sr-only">Actions</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id}>
                    <Td className="fx-cell-primary">
                      <span className="flex min-w-0 items-center gap-3">
                        <Avatar name={user.name ?? user.email} hue={personHue(user.id)} person={user.id} size="sm" />
                        <span className="min-w-0">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate font-medium text-foreground">{user.name ?? user.email}</span>
                            <AgentChip member={user} />
                          </span>
                          <span className="fx-cell-sub" title={user.email}>
                            {user.email}
                          </span>
                        </span>
                      </span>
                    </Td>
                    <Td>
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        <Badge tone={user.role === "admin" ? "accent" : "neutral"}>
                          {ROLE_COPY[user.role].label}
                        </Badge>
                        {/* A manager (PLAT-07): beside their role, set in the row's ⋯. An admin sees the team anyway. */}
                        {user.role !== "admin" && user.seesTeam ? (
                          <Badge tone="outline" title={t("seesTeamHint")}>
                            {t("seesTeam")}
                          </Badge>
                        ) : null}
                        <ConsoleRoleNote member={user} />
                      </span>
                      {/* The last-admin reason belongs to the ROW, stated once, under the role and not in the narrow actions cell. */}
                      {isRowLocked(roster, user.id) ? <span className="block whitespace-normal text-xs text-muted-foreground">{MEMBERSHIP_COPY.lastAdmin}</span> : null}
                    </Td>
                    <Td>
                      <Badge tone={user.disabledAt ? "serious" : "good"} className="fx-chip-dot">
                        {STATUS_COPY[user.status].label}
                      </Badge>
                    </Td>
                    <Td className="fx-col-secondary text-xs text-muted-foreground tabular-nums">
                      {formatDate(user.createdAt, locale)}
                    </Td>
                    <Td className="fx-cell-end text-right">
                      {isRowLocked(roster, user.id) ? null : (
                        <MemberActions member={user} words={{ let: t("letSeeTeam"), stop: t("stopSeeTeam"), stopConfirm: t("stopSeeTeamConfirm") }} />
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}

          <div className="border-t border-border/60 px-5 py-3 empty:hidden">
            <Pager
              path="/settings/people"
              param="page"
              page={page}
              pageSize={PAGE_SIZE}
              total={matched.length}
              shown={users.length}
            />
          </div>
        </SettingsSection>

        {/* Signed in through Admin, the list stays only while it has
            something to revoke. */}
        {(!directory || invites.length > 0) && (
          <SettingsSection
            id="invites"
            title={MEMBERSHIP_COPY.invitesTitle}
            // With no provider the invitation is accepted from its link, with a password (FNC-508).
            description={t(passwordIsTheDoor() ? "invitesBlurbPassword" : "invitesBlurb")}
            flush
          >
            {invites.length === 0 ? (
              <p className="px-5 py-4 text-sm text-muted-foreground">{MEMBERSHIP_COPY.invitesEmpty}</p>
            ) : (
              <Table className="fx-table-stack table-fixed">
                <thead>
                  <tr>
                    <Th>{MEMBERSHIP_COPY.columnEmail}</Th>
                    <Th className="w-[22%]">{MEMBERSHIP_COPY.columnRole}</Th>
                    <Th className="w-[14%]">Expires</Th>
                    <Th className="w-28">
                      <span className="sr-only">Actions</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {invites.map((invite) => (
                    <tr key={invite.id}>
                      <Td className="fx-cell-primary">
                        <Person name={invite.email} />
                      </Td>
                      <Td>
                        <Badge tone="neutral">{ROLE_COPY[invite.role].label}</Badge>
                      </Td>
                      <Td data-label="Expires" className="text-xs text-muted-foreground tabular-nums">
                        {formatDate(invite.expiresAt, locale)}
                      </Td>
                      <Td className="fx-cell-end text-right">
                        <RowActions
                          label={`Actions for ${invite.email}`}
                          actions={[
                            {
                              label: MEMBERSHIP_COPY.inviteRevoke,
                              tone: "danger",
                              run: revokeInviteAction.bind(null, invite.id),
                              confirm: {
                                title: `${MEMBERSHIP_COPY.inviteRevoke} the invitation for ${invite.email}?`,
                                message: "Their link stops working. You can invite them again.",
                                confirmLabel: MEMBERSHIP_COPY.inviteRevoke,
                              },
                            },
                          ]}
                        />
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </SettingsSection>
        )}
      </SettingsStack>
    </div>
  );
}

/**
 * A member's ⋯ menu: promote or demote, deactivate or reactivate.
 *
 * Fennec had no role control at all: the seed made one admin and every account
 * created afterwards was a member forever. Demotion and deactivation are
 * confirmed, promotion and reactivation are not: one pair takes something away
 * from somebody who has it, the other is undone by the same menu. Both actions
 * can REFUSE (the last active admin), and the refusal comes back as the menu's
 * error toast. The last admin's row carries no menu at all — the page states
 * the reason instead, and the server refuses regardless. The agent's row has
 * no Promote or Demote: its role is fixed at member, and the server refuses
 * that too (`AgentAdminError`).
 */
function MemberActions({ member, words }: { member: RosterMember; words: { let: string; stop: string; stopConfirm: string } }) {
  const roleAction =
    member.role === "admin"
      ? {
          label: MEMBERSHIP_COPY.demote,
          run: setUserRoleAction.bind(null, member.id, "member"),
          confirm: {
            title: `${MEMBERSHIP_COPY.demote}?`,
            message: "They keep their account.",
            confirmLabel: MEMBERSHIP_COPY.demote,
          },
        }
      : { label: MEMBERSHIP_COPY.promote, run: setUserRoleAction.bind(null, member.id, "admin") };
  // A manager (PLAT-07): a member who sees the team's numbers and records. Taking it away is confirmed, as a demotion is.
  const teamAction = member.seesTeam
    ? {
        label: words.stop,
        run: setUserSeesTeamAction.bind(null, member.id, false),
        confirm: { title: `${words.stop}?`, message: words.stopConfirm, confirmLabel: words.stop },
      }
    : { label: words.let, run: setUserSeesTeamAction.bind(null, member.id, true) };
  return (
    <RowActions
      label={`Actions for ${member.name ?? member.email}`}
      actions={[
        ...(member.kind === "agent" ? [] : [roleAction]),
        ...(member.role === "admin" ? [] : [teamAction]),
        member.disabledAt
          ? { label: MEMBERSHIP_COPY.reactivate, run: setUserDisabledAction.bind(null, member.id, false) }
          : {
              label: MEMBERSHIP_COPY.deactivate,
              tone: "danger",
              run: setUserDisabledAction.bind(null, member.id, true),
              confirm: {
                title: `${MEMBERSHIP_COPY.deactivate}?`,
                message: MEMBERSHIP_COPY.deactivateConfirm,
                confirmLabel: MEMBERSHIP_COPY.deactivate,
              },
            },
      ]}
    />
  );
}

/**
 * The company's agent, told apart from the people at a glance. It arrives from
 * Codefox Admin, never signs in, and reaches Fennec only through MCP; nothing
 * renders for a person. Beside it, an admin's pencil for how its Slack posts
 * begin (INT-06, the configuration plan's Day 8): the agent is the team's own.
 */
async function AgentChip({ member }: { member: RosterMember }) {
  if (member.kind !== "agent") return null;
  const [t, settings] = await Promise.all([getTranslations("settings.team"), getSettings(db)]);
  return (
    <>
      <Badge tone="outline" title={t("agentHint")}>
        {t("agent")}
      </Badge>
      <OutboundPostFormatsSetting formats={settings.outboundAgentPostFormats} />
    </>
  );
}

/**
 * What Codefox Admin says, shown only when it disagrees with what Fennec says.
 *
 * Two systems hold a role for the same person: the console records which role
 * somebody was *granted*, Fennec's `users.role` decides what they can actually
 * do here, and neither writes to the other. That is the suite's rule, not an
 * oversight — the feed decides whether you are in, the product decides what you
 * can do — but it means an admin can set `fennec:admin` in the console, watch
 * nothing happen in Fennec, and have nowhere to find out why.
 *
 * So the disagreement gets a badge, and the row already carries the control
 * that resolves it: promoting here is one click, and it goes through the
 * last-admin rule and writes the audit event, which is exactly what a change
 * copied automatically from a cache would skip.
 *
 * Agreement renders nothing. A workspace whose console is not wired — local
 * development, and any deployment without `CODEFOX_AUTH_ORIGIN` — has no
 * console role for anybody, so this never appears at all.
 */
async function ConsoleRoleNote({ member }: { member: RosterMember }) {
  if (!rolesDisagree(member)) return null;
  const t = await getTranslations("settings.team");
  const label = isRole(member.consoleRole) ? ROLE_COPY[member.consoleRole].label : member.consoleRole;
  return (
    <Badge tone="warning" title={t("consoleRoleHint", { role: member.consoleRole ?? "" })}>
      {t("consoleRole", { role: label ?? "" })}
    </Badge>
  );
}
