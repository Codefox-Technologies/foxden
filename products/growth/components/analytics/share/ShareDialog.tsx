"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { CheckboxGroup, RadioGroup, Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { CopyRow } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Input, PasswordInput } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { MultiSelect } from "@/packages/brand/react/TagInput";
import { toast } from "@/packages/brand/react/Toaster";

type Option = { value: string; label: string };

export interface ShareDefaults {
  name: string;
  site: string;
  sections: string[];
  periods: string[];
  foldSmall: boolean;
  embed: boolean;
  reports?: string[];
}

const SECTIONS: Option[] = [
  { value: "traffic", label: "Traffic" },
  { value: "pages", label: "Pages" },
  { value: "places", label: "Countries and devices" },
  { value: "goals", label: "Actions" },
  { value: "revenue", label: "Revenue by channel" },
];
const PERIODS: Option[] = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "12m", label: "12 months" },
];

/**
 * A new link's address shows once; its password is never shown again. Revenue is offered only to a
 * person who can manage Growth.
 */
export function ShareDialog({
  make,
  defaults,
  sites,
  revenue,
  reports = [],
  editing,
  open: controlled,
  onOpenChange,
  label = "Share",
  variant = "secondary",
}: {
  variant?: "primary" | "secondary";
  make: (prev: ActionState, form: FormData) => Promise<ActionState & { link?: string }>;
  defaults: ShareDefaults;
  sites: readonly Option[];
  revenue: boolean;
  /** The saved reports this person may put on a link (none that names people). */
  reports?: readonly Option[];
  /** Changing a link that exists: its password is kept, replaced or taken off; its end kept or set again. */
  editing?: { hasPassword: boolean };
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  label?: string;
}) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const [link, setLink] = useState<string | null>(null);
  const [sections, setSections] = useState<string[]>(defaults.sections);
  const [embed, setEmbed] = useState(defaults.embed);
  const [password, setPassword] = useState(editing ? "keep" : "replace");
  const offered = SECTIONS.filter((s) => s.value !== "revenue" || revenue || defaults.sections.includes("revenue"));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setLink(null);
      }}
    >
      {controlled === undefined ? (
        <DialogTrigger className={buttonClass({ variant })}>
          <Icon name="share-2" /> {label}
        </DialogTrigger>
      ) : null}
      <DialogContent>
        {link ? (
          <>
            <DialogTitle>The link is made</DialogTitle>
            <DialogDescription>Anyone who has it can open the page, without signing in. Copy it now: a password you set is never shown again.</DialogDescription>
            <CopyRow label="Link" value={link} />
            <DialogFooter>
              <Link href="/results/reports#links">Every shared link</Link>
              <DialogClose className={buttonClass({ variant: "primary" })}>Done</DialogClose>
            </DialogFooter>
          </>
        ) : (
          <ActionForm
            action={make}
            className="growth-stack"
            onSuccess={(state) => {
              const made = (state as { link?: string }).link;
              if (made) setLink(made);
              else {
                toast(state.notice ?? "Saved.", { tone: "success" });
                setOpen(false);
              }
            }}
          >
            <DialogTitle>{editing ? "Change the link" : "Share a read-only page of results"}</DialogTitle>
            <DialogDescription>A page in your brand that anyone with the link can open. It never shows a person, an address, a deal or a single visit.</DialogDescription>
            <Field label="Name" hint="For your own list. Viewers never see it." required>
              <Input name="name" maxLength={80} required defaultValue={defaults.name} />
            </Field>
            <CheckboxGroup legend="What it shows" name="sections" orientation="horizontal" options={offered} value={sections} onValueChange={setSections} />
            {reports.length || defaults.reports?.length ? (
              <>
                <input type="hidden" name="riders" value="1" />
                <Field label="Saved reports" hint="Up to 10. A report that names people cannot be shared." optional>
                  <MultiSelect name="reports" options={[...reports]} defaultValue={defaults.reports ?? []} max={10} />
                </Field>
              </>
            ) : null}
            <Switch name="fold_small" value="on" defaultChecked={defaults.foldSmall} label="Fold rows under 5 visitors" />
            <Field label="Site">
              <Select name="site" defaultValue={defaults.site}>
                {sites.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Viewers may pick">
              <MultiSelect name="periods" options={PERIODS} defaultValue={defaults.periods} />
            </Field>
            <Field label="Ends">
              <Select name="ends" defaultValue={editing ? "keep" : "90d"}>
                {editing ? <option value="keep">As it is</option> : null}
                <option value="30d">In 30 days</option>
                <option value="90d">In 90 days</option>
                <option value="1y">In a year</option>
                <option value="never">No end date</option>
              </Select>
            </Field>
            {editing?.hasPassword ? (
              <RadioGroup
                legend="Password"
                name="password_mode"
                value={password}
                onValueChange={setPassword}
                options={[
                  { value: "keep", label: "Keep it" },
                  { value: "replace", label: "Replace it (everyone types the new one)" },
                  { value: "remove", label: "Take it off" },
                ]}
              />
            ) : null}
            {!embed && (password === "replace" || !editing?.hasPassword) ? (
              <Field label="Password" hint="12 to 256 characters; it is never shown again." optional>
                <PasswordInput name="password" autoComplete="new-password" minLength={12} maxLength={256} />
              </Field>
            ) : null}
            <Switch name="embed" value="on" checked={embed} onCheckedChange={setEmbed} label="Allow it inside your own website" description="Only on your tracked sites' addresses. A link with a password cannot be placed there." />
            <DialogFooter>
              <DialogClose className={buttonClass({ variant: "ghost" })}>Cancel</DialogClose>
              <Button type="submit" variant="primary">
                {editing ? "Save" : "Make the link"}
              </Button>
            </DialogFooter>
          </ActionForm>
        )}
      </DialogContent>
    </Dialog>
  );
}
