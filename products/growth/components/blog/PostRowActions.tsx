"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { Icon } from "@/packages/brand/react/icons";
import { RowActions } from "@/packages/brand/react/RowActions";

type Act = (id: string) => Promise<ActionState>;

export function PostRowActions({ id, name, live, archived, actions }: { id: string; name: string; live: boolean; archived: boolean; actions: { duplicate: Act; archive: Act; restore: Act } }) {
  return (
    <RowActions
      label={`Actions for ${name}`}
      actions={[
        { label: "Duplicate", icon: <Icon name="copy" />, run: () => actions.duplicate(id), done: "Duplicated. This is the copy." },
        { label: "Bring it back", icon: <Icon name="archive-restore" />, run: () => actions.restore(id), done: `${name} is back, as a draft.`, hidden: !archived },
        {
          label: "Archive",
          icon: <Icon name="archive" />,
          run: () => actions.archive(id),
          done: `${name} is archived.`,
          tone: "danger",
          confirm: { title: `Archive ${name}?`, message: live ? "It comes off the blog at once, leaves this list and stays under Archived, where you can bring it back as a draft." : "It leaves this list and stays under Archived, where you can bring it back.", confirmLabel: "Archive" },
          hidden: archived,
        },
      ]}
    />
  );
}
