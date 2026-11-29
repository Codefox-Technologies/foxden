"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/packages/brand/react/controls";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";
import {
  DestinationDialog,
  humanError,
  type DestinationInput,
  type DestinationType,
  type EmailFieldOption,
  type MappableField,
} from "./DestinationDialog";
import { SecretReveal } from "./SecretReveal";

export function AddDestination({
  emailFields,
  mappableFields,
  fennecPaired,
  create,
}: {
  emailFields: EmailFieldOption[];
  mappableFields: MappableField[];
  fennecPaired: boolean;
  create: (input: DestinationInput) => Promise<{ id: string; secret?: string } | { error: string }>;
}) {
  const [createType, setCreateType] = useState<DestinationType>();
  const [secret, setSecret] = useState<string>();

  async function submit(input: DestinationInput): Promise<{ error?: string }> {
    const result = await create(input);
    if ("error" in result) return { error: humanError(result.error) };
    toast("Destination added", { tone: "success" });
    // A webhook's secret shows once, right now, and is never readable again.
    if (result.secret !== undefined) setSecret(result.secret);
    return {};
  }

  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button type="button" variant="primary">
            <Plus aria-hidden="true" className="size-4" />
            Add destination
          </Button>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem onSelect={() => setCreateType("email_notify")}>
            Email notification
          </MenuItem>
          <MenuItem onSelect={() => setCreateType("auto_reply")}>
            Auto-reply
          </MenuItem>
          <MenuItem onSelect={() => setCreateType("webhook")}>
            Webhook
          </MenuItem>
          <MenuItem disabled={!fennecPaired} onSelect={() => setCreateType("fennec")}>
            <span className="flex flex-col">
              <span>Fennec</span>
              {!fennecPaired ? (
                <span className="text-xs text-muted">Pair Fennec in Settings first</span>
              ) : null}
            </span>
          </MenuItem>
        </MenuContent>
      </Menu>

      {createType !== undefined ? (
        <DestinationDialog
          open
          onOpenChange={(open) => {
            if (!open) setCreateType(undefined);
          }}
          type={createType}
          emailFields={emailFields}
          mappableFields={mappableFields}
          submit={submit}
        />
      ) : null}
      {secret !== undefined ? <SecretReveal secret={secret} onClose={() => setSecret(undefined)} /> : null}
    </>
  );
}
