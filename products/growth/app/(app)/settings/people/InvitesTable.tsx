"use client";

import { MEMBERSHIP_COPY, ROLE_COPY } from "@codefox/shared/access/copy.ts";
import type { Role } from "@codefox/shared/access/membership.ts";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { RowActions } from "@/packages/brand/react/RowActions";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";

export interface InviteRow {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
}

export function InvitesTable({ invites, revoke }: { invites: readonly InviteRow[]; revoke: (id: string) => Promise<{ error?: string }> }) {
  return (
    <Table embedded className="growth-people-table" caption={MEMBERSHIP_COPY.invitesTitle} layout="fixed" stack="line">
      <THead>
        <Tr>
          <Th>{MEMBERSHIP_COPY.columnEmail}</Th>
          <Th width={150}>{MEMBERSHIP_COPY.columnRole}</Th>
          <Th width={150}>Link works until</Th>
          <Th width={64}>
            <span className="fx-sr-only">Actions</span>
          </Th>
        </Tr>
      </THead>
      <TBody>
        {invites.length === 0 ? (
          <TableEmpty columns={4} bare moment={false} hint={MEMBERSHIP_COPY.invitesEmpty} />
        ) : (
          invites.map((i) => (
            <Tr key={i.id}>
              <Td>
                <IdentCell lead={<Avatar name={i.email} size="md" />} title={i.email} />
              </Td>
              <Td label={MEMBERSHIP_COPY.columnRole}>
                <Chip tone="quiet">{ROLE_COPY[i.role].label}</Chip>
              </Td>
              <Td label="Link works until">
                <LocalTime at={i.expiresAt} format="date" />
              </Td>
              <Td end>
                <RowActions
                  label={`Actions for the invitation to ${i.email}`}
                  actions={[
                    {
                      label: MEMBERSHIP_COPY.inviteRevoke,
                      tone: "danger",
                      confirm: `The link sent to ${i.email} will stop working.`,
                      run: () => revoke(i.id),
                      done: MEMBERSHIP_COPY.inviteRevoked,
                    },
                  ]}
                />
              </Td>
            </Tr>
          ))
        )}
      </TBody>
    </Table>
  );
}
