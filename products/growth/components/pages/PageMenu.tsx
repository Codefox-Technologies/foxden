"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { useRouter } from "next/navigation";
import { answerOf } from "@/components/shell/answers";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Menu, MenuButton, MenuContent, MenuItem } from "@/packages/brand/react/Popover";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { PAGE_TEST_WORDS } from "@/lib/pages/words";

export function PageMenu({
  id,
  name,
  archived,
  live,
  testRunning = false,
  postAboutHref,
  actions,
}: {
  id: string;
  name: string;
  archived: boolean;
  live: boolean;
  /** Archiving ends a running A/B test, said before the press. */
  testRunning?: boolean;
  postAboutHref?: string | null;
  actions: { duplicate: (id: string) => Promise<ActionState>; archive: (id: string) => Promise<ActionState>; restore: (id: string) => Promise<ActionState> };
}) {
  const confirm = useConfirm();
  const router = useRouter();
  const run = async (what: string, act: () => Promise<ActionState>) => {
    const done = await answerOf(act());
    if (done?.error) toastError(`Not ${what}`, done.error);
    else if (done?.notice) toast(done.notice, { tone: "success" });
  };
  return (
    <Menu>
      <MenuButton label="More" size="default" />
      <MenuContent>
        {postAboutHref ? (
          <MenuItem onSelect={() => router.push(postAboutHref)}>
            <Icon name="megaphone" /> Write a post about it
          </MenuItem>
        ) : null}
        <MenuItem onSelect={() => void run("duplicated", () => actions.duplicate(id))}>
          <Icon name="copy" /> Duplicate
        </MenuItem>
        {archived ? (
          <MenuItem onSelect={() => void run("brought back", () => actions.restore(id))}>
            <Icon name="archive-restore" /> Bring it back
          </MenuItem>
        ) : (
          <MenuItem
            onSelect={() =>
              void confirm({
                title: `Archive ${name}?`,
                message: `${live ? "It comes off the web at once, and stays under Archived, where you can bring it back as a draft." : "It stays under Archived, where you can bring it back."}${testRunning ? ` ${PAGE_TEST_WORDS.endsWithIt}` : ""}`,
                confirmLabel: "Archive",
                tone: "danger",
              }).then((ok) => (ok ? run("archived", () => actions.archive(id)) : undefined))
            }
          >
            <Icon name="archive" /> Archive
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}
