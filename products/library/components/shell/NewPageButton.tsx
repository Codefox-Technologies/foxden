"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { PlusIcon } from "@/components/icons";
import { createUntitledPageAction } from "@/components/pages/quick-actions";
import { caught } from "@/components/rooms/failed";
import { Button } from "@/packages/brand/react/controls";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/packages/brand/react/Popover";
import { toastError } from "@/packages/brand/react/Toaster";

/**
 * With one space to write in it is a button; with several it asks which. `createPage` decides the edit
 * right again on the server.
 */
export function NewPageButton({ spaces, label = "New page", primary = false }: { spaces: ReadonlyArray<{ id: string; name: string }>; label?: string; primary?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (spaces.length === 0) return null;
  const make = (spaceId: string) =>
    start(async () => {
      const made = await caught("The page was not made", createUntitledPageAction(spaceId, null));
      if (!made) return;
      if (made.id) router.push(`/p/${made.id}?new=1`);
      else toastError("The page was not made", new Error(made.error ?? "Could not make the page."));
    });
  const variant = primary ? "primary" : undefined;
  if (spaces.length === 1)
    return (
      <Button type="button" variant={variant} loading={pending} loadingLabel="Making it…" onClick={() => make(spaces[0]!.id)}>
        <PlusIcon size={16} />
        {label}
      </Button>
    );
  return (
    <Menu>
      <MenuTrigger className={`fx-btn${primary ? " fx-btn-primary" : ""}`} aria-busy={pending || undefined}>
        <PlusIcon size={16} />
        {label}
      </MenuTrigger>
      <MenuContent align="end">
        <MenuLabel>Write it in</MenuLabel>
        {spaces.map((s) => (
          <MenuItem key={s.id} disabled={pending} onSelect={() => make(s.id)}>
            {s.name}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
