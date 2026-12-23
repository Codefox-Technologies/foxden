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
import { centralDirectoryConfig, mailIsOff } from "@/lib/config/env";
import { userInvites, users } from "@/lib/db/schema";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Alert } from "@/packages/brand/react/Notice";
import { RowActions } from "@/packages/brand/react/RowActions";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import InviteUserForm from "./InviteUserForm";
import { revokeInviteAction, setUserActiveAction, setUserRoleAction } from "../actions";
import s from "../settings.module.css";
import { personLabel, shownAddress } from "@/lib/guest-label";

export const metadata: Metadata = { title: "People" };
export const dynamic = "force-dynamic";

/** With no mail service the invitation is a link handed over on the spot (`inviteUserAction`), never an email. */
const INVITE_NO_MAIL = "No mail service is set up, so no email is sent: you get a link to pass on yourself.";

export default async function SettingsUsersPage() {
  const viewer = await requireAdminPageUser();
  const directory = centralDirectoryConfig();
  // Admin manages people, so there is no People page here and the actions refuse.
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

  // Neither used, nor revoked, nor expired.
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

  // What the shared last-admin predicate (`isRowLocked`) reads. Invitations are not folded in: an org could
  // demote its only working admin on the strength of an unaccepted email.
  const snapshot = people.map((p) => ({
    id: p.id,
    email: p.email,
    name: p.name,
    role: p.role,
    status: memberStatus({ deactivatedAt: p.deactivatedAt }),
  }));

  return (
    <>
      <HeadBand composition="collection" className={dash.band}>
        <PageHeader title="People" />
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
                    {/* The role's own word, never the stored value. */}
                    <Td>
                      <Chip tone="quiet">{ROLE_COPY[p.role].label}</Chip>
                    </Td>
                    <Td>
                      <Chip tone={status === "active" ? "success" : "quiet"}>{STATUS_COPY[status].label}</Chip>
                    </Td>
                    <Td title={formatDateTime(p.createdAt)}>{formatDate(p.createdAt)}</Td>
                    {/* The last admin can be neither demoted nor deactivated; the actions keep their own guards. */}
                    <Td align="end">
                      {isRowLocked(snapshot, p.id) ? (
                        <span className="fx-hint" title={MEMBERSHIP_COPY.lastAdmin}>
                          {MEMBERSHIP_COPY.lastAdminRow}
                        </span>
                      ) : (
                        <RowActions
                          label={`Actions for ${p.email}`}
                          actions={[
                            // An agent is always a member, so it has neither.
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
                            // Deactivation, never deletion: it signs the person out everywhere and locks them out.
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

        {pending.length > 0 && (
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
                {pending.map((i) => (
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
                ))}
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
