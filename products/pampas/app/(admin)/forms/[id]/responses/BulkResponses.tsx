"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/packages/brand/react/icons";
import { BulkBar, BulkSelectionProvider, useBulkSelect } from "@/packages/brand/react/Selection";
import { Table } from "@/packages/brand/react/Table";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

/**
 * The responses table with its selection: the server draws the rows (and
 * their PickBoxes), this holds which are picked and swaps the toolbar for the
 * bulk bar while any are. `ids` are the rows that can be deleted.
 */
export function BulkResponses({
  ids,
  remove,
  toolbar,
  footer,
  children,
}: {
  ids: string[];
  remove: (responseIds: string[]) => Promise<{ deleted: number; error?: string }>;
  toolbar: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const selection = useBulkSelect(ids);
  const router = useRouter();
  const words = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "response" : "responses"}`;

  async function deletePicked() {
    try {
      const result = await remove([...selection.picked]);
      if (result.error) toastError("Could not delete every response", result.error);
      if (result.deleted) toast(`${words(result.deleted)} deleted`, { tone: "success", description: "Restorable from Deleted for 30 days." });
    } catch (err) {
      if (isRedirect(err)) throw err;
      toastError("Could not delete the responses", err);
    }
    selection.clear();
    router.refresh();
  }

  return (
    <BulkSelectionProvider selection={selection}>
      <Table
        caption="Responses"
        stack="line"
        // scrolls sideways inside its frame with the respondent pinned, rather than clipping the last columns
        wide
        toolbar={selection.count ? (
          <BulkBar
            count={selection.count}
            total={selection.total}
            onClear={selection.clear}
            actions={[{
              label: "Delete",
              icon: <Icon name="trash-2" />,
              destructive: true,
              confirm: {
                title: `Delete ${words(selection.count)}?`,
                message: "They leave the list and the summary, and their pending deliveries are cancelled. You can restore them from Deleted for 30 days.",
                confirmLabel: "Delete",
              },
              onAction: deletePicked,
            }]}
          />
        ) : toolbar}
        footer={footer}
      >
        {children}
      </Table>
    </BulkSelectionProvider>
  );
}
