import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { and, asc, gt, isNull } from "drizzle-orm";
import {
  DIRECTORY_COPY,
  isRowLocked,
  memberStatus,
  MEMBERSHIP_COPY,
  ROLE_COPY,
  STATUS_COPY,
} from "@codefox/shared/access";
import { formatDate, formatDateTime } from "@codefox/shared/format";
import dash from "@/components/dashboard/dashboard.module.css";
import { peopleFromAdmin } from "@/lib/access/people-from-admin";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { centralDirectoryConfig, env, mailIsOff } from "@/lib/config/env";
import { userInvites, users } from "@/lib/db/schema";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine, SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Alert } from "@/packages/brand/react/Notice";
import { RowActions } from "@/packages/brand/react/RowActions";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import InviteUserForm from "./InviteUserForm";
import { revokeInviteAction, setUserActiveAction, setUserRoleAction } from "../actions";
import s from "../settings.module.css";
import { orgName } from "@/lib/config/org";
import { personLabel, shownAddress } from "@/lib/guest-label";

export const metadata: Metadata = { title: "People" };
export const dynamic = "force-dynamic";

/** With no mail service the invitation is a link handed over on the spot (`inviteUserAction`), never an email. */
const INVITE_NO_MAIL = "No mail service is set up, so no email is sent: you get a link to pass on yourself.";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default async function SettingsUsersPage() {
  const viewer = await requireAdminPageUser();
  // Signed in through Admin: Admin's People page is the one place to invite.
  const directory = centralDirectoryConfig();
  // PEOPLE_MANAGED_BY=admin: Admin manages people, so there is no People page here (a setting has one home) and the
  // menu leads to Admin's. Everything below is Corsac managing its own people (the actions refuse otherwise).
  if (peopleFromAdmin() && directory) redirect(directory.adminUrl);

  const people = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      deactivatedAt: users.deactivatedAt,
      kind: users.kind,
      ownerUserId: users.ownerUserId,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(asc(users.createdAt));
  const nameOf = new Map(people.map((p) => [p.id, personLabel(p.name, p.email)]));
  const deactivated = people.filter((p) => p.deactivatedAt !== null).length;
  const agentCount = people.filter((p) => p.kind === "agent").length;

  // Pending = neither used, nor revoked, nor expired; a dead invite simply
  // drops off the list.
  const pending = await db
    .select({
      id: userInvites.id,
      email: userInvites.email,
      role: userInvites.role,
      expiresAt: userInvites.expiresAt,
    })
    .from(userInvites)
    .where(
      and(
        isNull(userInvites.usedAt),
        isNull(userInvites.revokedAt),
        gt(userInvites.expiresAt, new Date()),
      ),
    )
    .orderBy(asc(userInvites.expiresAt));

  // The snapshot the shared last-admin predicate (`isRowLocked`, the one Arctic
  // and Fennec ask) reads. Invitations are not folded in: an invited admin who
  // has never signed in must not count toward the tally, or an org could demote
  // its only working admin on the strength of an unaccepted email.
  const snapshot = people.map((p) => ({
    id: p.id,
    email: p.email,
    name: p.name,
    role: p.role,
    status: memberStatus({ deactivatedAt: p.deactivatedAt }),
  }));

  // The head sentence is counted off the same rows the tables draw (canon 10).
  const description =
    `${plural(people.length, "person", "people")}` +
    (agentCount ? `, ${agentCount === 1 ? "1 of them an agent" : `${agentCount} of them agents`}` : "") +
    (deactivated ? `, ${deactivated} deactivated` : "") +
    `, and ${plural(pending.length, "open invitation")}`;

  return (
    <>
      <HeadBand composition="collection" className={dash.band}>
        <PageHeader title="People" description={description} />
        <ScopeLine scope={orgName()}>, everyone who can sign in to Corsac and what they can do</ScopeLine>
      </HeadBand>

      <div className={s.body}>
        {directory ? (
          <Alert tone="info" role="note" live="off">
            {DIRECTORY_COPY.blurb} <a href={directory.adminUrl}>{DIRECTORY_COPY.open}</a>
          </Alert>
        ) : null}

        <section className={s.list}>
          <SectionHead title={MEMBERSHIP_COPY.membersTitle} count={people.length} aside={MEMBERSHIP_COPY.peopleBlurb} />
          <Table caption={MEMBERSHIP_COPY.membersTitle} layout="fixed" stack="line">
            <THead>
              <Tr>
                <Th>{MEMBERSHIP_COPY.columnPerson}</Th>
                <Th width={120}>{MEMBERSHIP_COPY.columnRole}</Th>
                <Th width={140}>{MEMBERSHIP_COPY.columnStatus}</Th>
                <Th width={130}>{MEMBERSHIP_COPY.columnJoined}</Th>
                <Th width={120}>
                  <span className="fx-sr-only">Actions</span>
                </Th>
              </Tr>
            </THead>
            <TBody>
              {people.map((p) => {
                const name = personLabel(p.name, p.email);
                const status = memberStatus({ deactivatedAt: p.deactivatedAt });
                const who = p.id === viewer.id ? "yourself" : name;
                return (
                  <Tr key={p.id}>
                    <Td>
                      <IdentCell
                        lead={
                          <Avatar
                            name={name}
                            person={p.id}
                            size="md"
                            mark={p.kind === "agent" ? <Icon name="bot" /> : undefined}
                          />
                        }
                        title={name}
                        mark={p.id === viewer.id ? <Chip size="sm" tone="quiet">You</Chip> : undefined}
                        sub={
                          p.kind === "agent"
                            ? `Agent${p.ownerUserId && nameOf.has(p.ownerUserId) ? `, owned by ${nameOf.get(p.ownerUserId)}` : ""}`
                            : p.name
                              ? (shownAddress(p.email) ?? undefined)
                              : undefined
                        }
                      />
                    </Td>
                    {/* The role's own word, not the stored value: ROLE_COPY is
                        what Arctic's People panel and Fennec's team table say. */}
                    <Td>
                      <Chip tone="quiet">{ROLE_COPY[p.role].label}</Chip>
                    </Td>
                    <Td>
                      <Chip tone={status === "active" ? "success" : "quiet"}>{STATUS_COPY[status].label}</Chip>
                    </Td>
                    <Td title={formatDateTime(p.createdAt)}>{formatDate(p.createdAt)}</Td>
                    {/* The last admin can be neither demoted nor deactivated, so
                        the row says why instead of offering a menu whose every
                        entry would only error; the actions keep their own
                        guards as a backstop. */}
                    <Td align="end">
                      {isRowLocked(snapshot, p.id) ? (
                        <span className="fx-hint" title={MEMBERSHIP_COPY.lastAdmin}>
                          {MEMBERSHIP_COPY.lastAdminRow}
                        </span>
                      ) : (
                        <RowActions
                          label={`Actions for ${p.email}`}
                          actions={[
                            // Demotion is confirmed: it takes the instance's
                            // settings away from someone who has them. An agent
                            // is always a member (0033), so it has neither.
                            ...(p.kind === "agent"
                              ? []
                              : [
                                  p.role === "admin"
                                    ? {
                                        label: MEMBERSHIP_COPY.demote,
                                        run: setUserRoleAction.bind(null, p.id, "member"),
                                        done: `${name} can use Corsac, and no longer manages it`,
                                        confirm: {
                                          title: `Stop ${who} managing Corsac?`,
                                          message: "They keep their account and documents, and lose the settings pages.",
                                          confirmLabel: MEMBERSHIP_COPY.demote,
                                        },
                                      }
                                    : {
                                        label: MEMBERSHIP_COPY.promote,
                                        run: setUserRoleAction.bind(null, p.id, "admin"),
                                        done: `${name} can now manage Corsac`,
                                      },
                                ]),
                            // Deactivation, never deletion: it signs the person
                            // out everywhere and locks them out, and the confirm
                            // says what survives.
                            p.deactivatedAt !== null
                              ? {
                                  label: MEMBERSHIP_COPY.reactivate,
                                  run: setUserActiveAction.bind(null, p.id, true),
                                  done: `${name} can sign in again`,
                                }
                              : {
                                  label: MEMBERSHIP_COPY.deactivate,
                                  tone: "danger" as const,
                                  run: setUserActiveAction.bind(null, p.id, false),
                                  done: `Deactivated ${name}`,
                                  confirm: {
                                    title: `Deactivate ${who}?`,
                                    message: MEMBERSHIP_COPY.deactivateConfirm,
                                    confirmLabel: MEMBERSHIP_COPY.deactivate,
                                  },
                                },
                          ]}
                        />
                      )}
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        </section>

        {/* Signed in through Admin, the pending list stays only while it has
            something to revoke, and the invite form is not drawn. */}
        {(!directory || pending.length > 0) && (
          <section className={s.list}>
            <SectionHead
              title={MEMBERSHIP_COPY.invitesTitle}
              count={pending.length}
              aside="A link works once and stops working when it expires. Send a new one to replace it."
            />
            <Table caption={MEMBERSHIP_COPY.invitesTitle} layout="fixed" stack="line">
              <THead>
                <Tr>
                  <Th>{MEMBERSHIP_COPY.columnEmail}</Th>
                  <Th width={120}>{MEMBERSHIP_COPY.columnRole}</Th>
                  <Th width={190}>Expires</Th>
                  <Th width={56}>
                    <span className="fx-sr-only">Actions</span>
                  </Th>
                </Tr>
              </THead>
              <TBody>
                {pending.length === 0 ? (
                  <TableEmpty columns={4} bare hint={MEMBERSHIP_COPY.invitesEmpty} />
                ) : (
                  pending.map((i) => (
                    <Tr key={i.id}>
                      <Td>
                        <IdentCell lead={<Avatar name={i.email} size="md" />} title={i.email} />
                      </Td>
                      <Td>
                        <Chip tone="quiet">{ROLE_COPY[i.role].label}</Chip>
                      </Td>
                      <Td>{formatDateTime(i.expiresAt)}</Td>
                      <Td align="end">
                        <RowActions
                          label={`Actions for ${i.email}`}
                          actions={[
                            {
                              label: MEMBERSHIP_COPY.inviteRevoke,
                              tone: "danger",
                              run: revokeInviteAction.bind(null, i.id),
                              done: `Revoked the invitation to ${i.email}`,
                              confirm: {
                                title: `Revoke the invitation to ${i.email}?`,
                                message: "The link in their email stops working at once. Send a new one to invite them again.",
                                confirmLabel: "Revoke invitation",
                              },
                            },
                          ]}
                        />
                      </Td>
                    </Tr>
                  ))
                )}
              </TBody>
            </Table>
          </section>
        )}

        {!directory && (
          <SettingsSection title={MEMBERSHIP_COPY.inviteTitle} description={mailIsOff() ? INVITE_NO_MAIL : MEMBERSHIP_COPY.inviteBlurb}>
            <InviteUserForm />
          </SettingsSection>
        )}
      </div>
    </>
  );
}
