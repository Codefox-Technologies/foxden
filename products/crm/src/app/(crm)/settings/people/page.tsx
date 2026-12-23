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
  // While Admin manages people there is no People page here, and this address leads to Admin's.
  const inAdmin = settingsInAdmin().people;
  if (inAdmin) redirect(inAdmin);

  const [t, tc, locale, roster, invites] = await Promise.all([
    getTranslations("settings.team"),
    getTranslations("common"),
    getLocale(),
    teamRoster(db),
    listPendingInvites(db),
  ]);

  // `teamRoster` reads the whole roster, so narrowing here keeps the counts true. `isRowLocked` also needs
  // every member to know who the last admin is.
  const matched = roster.filter((member) => {
    if (role && member.role !== role) return false;
    if (status && member.status !== status) return false;
    if (!query) return true;
    return `${member.name} ${member.email}`.toLowerCase().includes(query);
  });
  const users = matched.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const directory = centralDirectoryConfig();
  const join = workplaceJoin();

  // The company's agent has an account but is not a member.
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
            /*
             * NOT `MEMBERSHIP_COPY.inviteBlurb`: it says they will get an email, and Fennec sends no staff invite
             * mail.
             */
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
          // Who may let themselves in is this instance's own list. With both providers' doors closed, or nothing to
          // join by, it names no domain. In directory mode there is no subtitle.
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
                        {user.role !== "admin" && user.seesTeam ? (
                          <Badge tone="outline" title={t("seesTeamHint")}>
                            {t("seesTeam")}
                          </Badge>
                        ) : null}
                        <ConsoleRoleNote member={user} />
                      </span>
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

        {(!directory || invites.length > 0) && (
          <SettingsSection
            id="invites"
            title={MEMBERSHIP_COPY.invitesTitle}
            // With no provider the invitation is accepted from its link, with a password.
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
 * Demotion and deactivation are confirmed. Both can be refused (the last active admin), and the server
 * refuses regardless of what the menu shows. The agent's role is fixed at member (`AgentAdminError`).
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
 * The agent never signs in and reaches Fennec only through MCP. Beside it, an admin's pencil for how its
 * Slack posts begin.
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
 * Shown only when Codefox Admin's granted role disagrees with Fennec's `users.role`. Neither writes to the
 * other: the feed decides whether you are in, the product what you can do. Never copy the console's role
 * over automatically: promoting here goes through the last-admin rule and the audit. With no console wired
 * this never appears.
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
