"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Ellipsis, EyeOff, Pencil, SlidersHorizontal } from "lucide-react";
import type { ActionState } from "@codefox/shared/http/action";
import { Dialog, useConfirm } from "@brand/react/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { toast } from "@brand/react/toast-store";
import { ModalContent, ModalFooter } from "@/components/modal";
import { Field, Input } from "@/components/ui";

type Run = () => Promise<ActionState | void>;

/**
 * A field's ⋯ on a record's Fields card, for an admin (Corwin:
 * Twenty puts the data model on the record): rename one of the team's own
 * fields, move it, hide a field for everyone, or open it in Settings. Each
 * entry is a server action the card bound, the same ones Settings → Customize
 * uses, so the rules and the audit row are the same.
 */
export function FieldMenu({
  label,
  settings,
  rename,
  up,
  down,
  hide,
}: {
  label: string;
  /** Settings → Customize for the record type; none for one that has no page there. */
  settings?: string;
  rename?: (label: string) => Promise<ActionState>;
  up?: Run;
  down?: Run;
  /** Off every record page, form and list for the team (a built-in field), or archived (one of the team's own). */
  hide?: { run: Run; message: string };
}) {
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (work: Run) =>
    start(async () => {
      const result = await work();
      if (result && result.error) toast(`Could not change ${label}`, { tone: "danger", description: result.error });
    });

  return (
    <>
      <Menu>
        <MenuTrigger className="fx-field-menu" aria-label={`Options for ${label}`} disabled={pending}>
          <Ellipsis className="size-3.5" aria-hidden />
        </MenuTrigger>
        <MenuContent align="end" className="min-w-48">
          {rename ? (
            <MenuItem onSelect={() => setRenaming(true)}>
              <Pencil size={15} aria-hidden />
              Rename
            </MenuItem>
          ) : null}
          {up ? (
            <MenuItem onSelect={() => run(up)}>
              <ArrowUp size={15} aria-hidden />
              Move up
            </MenuItem>
          ) : null}
          {down ? (
            <MenuItem onSelect={() => run(down)}>
              <ArrowDown size={15} aria-hidden />
              Move down
            </MenuItem>
          ) : null}
          {settings ? (
            <MenuItem asChild>
              <Link href={settings}>
                <SlidersHorizontal size={15} aria-hidden />
                Edit in Settings
              </Link>
            </MenuItem>
          ) : null}
          {hide ? (
            <MenuItem
              tone="danger"
              onSelect={() =>
                void confirm({ title: `Hide ${label} for everyone?`, message: hide.message, confirmLabel: "Hide for everyone" }).then((yes) => {
                  if (yes) run(hide.run);
                })
              }
            >
              <EyeOff size={15} aria-hidden />
              Hide for everyone
            </MenuItem>
          ) : null}
        </MenuContent>
      </Menu>
      {rename ? (
        <Dialog open={renaming} onClose={() => setRenaming(false)}>
          <ModalContent title={`Rename ${label}`} description="The new name shows on every record, list and report. Its key stays, so agents and imports are unaffected.">
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                const next = String(new FormData(event.currentTarget).get("label") ?? "");
                start(async () => {
                  const result = await rename(next);
                  if (result.error) setError(result.error);
                  else setRenaming(false);
                });
              }}
            >
              <Field label="Name">
                <Input name="label" defaultValue={label} required maxLength={60} data-autofocus />
              </Field>
              <ModalFooter label="Rename" pending={pending} error={error ?? undefined} />
            </form>
          </ModalContent>
        </Dialog>
      ) : null}
    </>
  );
}
