"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/packages/brand/react/controls";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";
import {
  DestinationDialog,
  type DestinationInput,
  type DestinationType,
  type EmailFieldOption,
  type FieldOption,
  type GrowthFormOption,
  type GrowthSurveyOption,
  type MappableField,
} from "./DestinationDialog";
import { SecretReveal } from "./SecretReveal";
import { humanError } from "@/lib/destinations/words";

export function AddDestination({
  emailFields,
  mappableFields,
  fennecPaired,
  growth,
  growthSurveys = null,
  fields,
  sechura = false,
  create,
}: {
  emailFields: EmailFieldOption[];
  mappableFields: MappableField[];
  fennecPaired: boolean;
  /** Growth's forms while the link is on; null draws no Growth choice. */
  growth: GrowthFormOption[] | null;
  /** Growth's longer surveys while the link is on; null draws no Growth survey choice. */
  growthSurveys?: GrowthSurveyOption[] | null;
  fields: FieldOption[];
  /** This server is linked to a Sechura: the choice is drawn. Sechura says, in the dialog, which boards are the person's to connect. */
  sechura?: boolean;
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
              <span>Customers</span>
              {!fennecPaired ? (
                <span className="text-xs text-muted">Pair it in Settings first</span>
              ) : null}
            </span>
          </MenuItem>
          {growth ? (
            <MenuItem onSelect={() => setCreateType("growth")}>
              Marketing
            </MenuItem>
          ) : null}
          {growthSurveys ? (
            <MenuItem onSelect={() => setCreateType("growth_survey")}>
              Marketing survey
            </MenuItem>
          ) : null}
          {sechura ? (
            <MenuItem onSelect={() => setCreateType("sechura")}>
              Work
            </MenuItem>
          ) : null}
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
          growthForms={growth ?? []}
          growthSurveys={growthSurveys ?? []}
          fields={fields}
          submit={submit}
        />
      ) : null}
      {secret !== undefined ? <SecretReveal secret={secret} onClose={() => setSecret(undefined)} /> : null}
    </>
  );
}
