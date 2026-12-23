"use client";

import { MEMBERSHIP_COPY, ROLE_COPY } from "@codefox/shared/access/copy.ts";
import type { Role } from "@codefox/shared/access/membership.ts";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { RowActions } from "@/packages/brand/react/RowActions";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { HEAD } from "@/lib/brand/head";

export interface PersonRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  agent: boolean;
  joined: string;
  /** The only person who can manage Growth: their level cannot be lowered. */
  onlyManager: boolean;
  you: boolean;
}

export function PeopleTable({ people, setLevel }: { people: readonly PersonRow[]; setLevel: (userId: string, level: string) => Promise<{ error?: string }> }) {
  return (
    <Table embedded className="growth-people-table" caption={MEMBERSHIP_COPY.membersTitle} layout="fixed" stack="line">
      <THead>
        <Tr>
          <Th>{MEMBERSHIP_COPY.columnPerson}</Th>
          <Th width={150}>{MEMBERSHIP_COPY.columnRole}</Th>
          <Th width={150}>{MEMBERSHIP_COPY.columnJoined}</Th>
          <Th width={64}>
            <span className="fx-sr-only">Actions</span>
          </Th>
        </Tr>
      </THead>
      <TBody>
        {people.map((p) => (
          <Tr key={p.id}>
            <Td>
              <IdentCell
                lead={<Avatar name={p.name} person={p.id} size="md" mark={p.agent ? <Icon name="bot" /> : undefined} />}
                title={p.you ? `${p.name} (${MEMBERSHIP_COPY.selfNote})` : p.name}
                sub={p.agent ? `${p.email}, an agent` : p.email}
              />
            </Td>
            <Td label={MEMBERSHIP_COPY.columnRole}>
              <Chip tone={p.role === "admin" ? "accent" : "quiet"}>{ROLE_COPY[p.role].label}</Chip>
            </Td>
            <Td label={MEMBERSHIP_COPY.columnJoined}>
              <LocalTime at={p.joined} format="date" />
            </Td>
            <Td end>
              <RowActions
                label={`Actions for ${p.name}`}
                actions={[
                  {
                    label: MEMBERSHIP_COPY.promote,
                    icon: <Icon name="users" />,
                    hidden: p.agent || p.role === "admin",
                    run: () => setLevel(p.id, "admin"),
                    done: `${p.name} can manage ${HEAD.name}.`,
                  },
                  {
                    label: MEMBERSHIP_COPY.demote,
                    icon: <Icon name="user-round" />,
                    hidden: p.role !== "admin",
                    disabled: p.onlyManager,
                    run: () => setLevel(p.id, "member"),
                    confirm: p.you ? `You will no longer be able to manage ${HEAD.name}, or change anyone's level.` : undefined,
                    done: `${p.name} can use ${HEAD.name}.`,
                  },
                ]}
              />
            </Td>
          </Tr>
        ))}
      </TBody>
    </Table>
  );
}
