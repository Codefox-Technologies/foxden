"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Icon } from "@/packages/brand/react/icons";
import { BulkBar, BulkSelectionProvider, useBulkSelect } from "@/packages/brand/react/Selection";
import { Table } from "@/packages/brand/react/Table";
import { toast, toastError } from "@/packages/brand/react/Toaster";

type Act = (id: string, contactIds: string[]) => Promise<ActionState>;

/**
 * Remove from journey and Leave them out are anyone's; Let them in is for a person who can manage the
 * app.
 */
export function PeopleTable({
  id,
  ids,
  held,
  manage,
  toolbar,
  remove,
  letIn,
  leaveOut,
  children,
}: {
  id: string;
  ids: string[];
  held: boolean;
  manage: boolean;
  toolbar: ReactNode;
  remove: Act;
  letIn: (id: string, pick: { contactIds: string[] }) => Promise<ActionState>;
  leaveOut: Act;
  children: ReactNode;
}) {
  const selection = useBulkSelect(ids);
  const router = useRouter();
  async function run(act: Act): Promise<void> {
    const done = await answerOf(act(id, [...selection.picked]));
    if (done.error) {
      toastError("That did not work", done.error);
      return;
    }
    if (done.notice) toast(done.notice, { tone: "success" });
    selection.clear();
    router.refresh();
  }
  const actions = held
    ? [
        ...(manage ? [{ label: "Let them in", icon: <Icon name="log-in" />, onAction: () => run((jid, contactIds) => letIn(jid, { contactIds })), confirm: { title: "Let them in?", message: "They start at the first step now, past today's limit.", confirmLabel: "Let them in" } }] : []),
        { label: "Leave them out", icon: <Icon name="user-x" />, onAction: () => run(leaveOut), destructive: true as const, confirm: { title: "Leave them out?", message: "They do not enter, and are recorded as left out while waiting.", confirmLabel: "Leave them out", tone: "danger" as const } },
      ]
    : [{ label: "Remove from journey", icon: <Icon name="user-x" />, onAction: () => run(remove), destructive: true as const, confirm: { title: "Take them out of the journey?", message: "They leave where they stand and get none of its emails still to come.", confirmLabel: "Take them out", tone: "danger" as const } }];
  return (
    <BulkSelectionProvider selection={selection}>
      <Table caption="People in this journey" className="growth-jn-people" stack="line" layout="fixed" toolbar={selection.count ? <BulkBar count={selection.count} total={selection.total} onClear={() => selection.clear()} actions={actions} /> : toolbar}>
        {children}
      </Table>
    </BulkSelectionProvider>
  );
}
