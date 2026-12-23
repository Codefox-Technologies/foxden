"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { CheckboxGroup, Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { MultiSelect, TagInput } from "@/packages/brand/react/TagInput";
import NextLink from "next/link";
import { Link } from "@/packages/brand/react/Link";
import { toast } from "@/packages/brand/react/Toaster";
import { REPORT_REFUSE } from "@/lib/results-reports/words";
import { HEAD } from "@/lib/brand/head";

type Option = { value: string; label: string };

export interface ReportDefaults {
  name: string;
  site: string;
  sections: string[];
  foldSmall: boolean;
  frequency: "weekly" | "monthly";
  weekday: number;
  hour: number;
  sender: string;
  share: string;
  reports?: string[];
}

const SECTIONS: Option[] = [
  { value: "traffic", label: "Traffic" },
  { value: "pages", label: "Top pages" },
  { value: "sources", label: "Sources and campaigns" },
  { value: "countries", label: "Countries" },
  { value: "goals", label: "Actions" },
  { value: "revenue", label: "Revenue" },
];
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/**
 * Outside addresses are a manager's only. Save and start is the person's release; Change adds its
 * recipients to those the mail has.
 */
export function ReportDialog({
  make,
  defaults,
  sites,
  people,
  channels,
  configured,
  senders,
  shares,
  manager,
  timeZone,
  reports = [],
  editing = false,
  label = "Send by email",
  variant = "secondary",
}: {
  variant?: "primary" | "secondary";
  /** The saved reports this person may put in a mail (none that names people). */
  reports?: readonly Option[];
  make: (prev: ActionState, form: FormData) => Promise<ActionState & { href?: string }>;
  defaults: ReportDefaults;
  sites: readonly Option[];
  people: readonly Option[];
  channels: readonly Option[];
  configured: boolean;
  senders: readonly Option[];
  shares: readonly Option[];
  manager: boolean;
  timeZone: string;
  editing?: boolean;
  label?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [recipients, setRecipients] = useState<string[]>([]);
  const problem = !configured ? REPORT_REFUSE.noMail : !senders.length ? REPORT_REFUSE.noSender : null;
  const channel = channels.some((c) => recipients.includes(`destination:${c.value}`));
  const [sections, setSections] = useState<string[]>(defaults.sections);
  const [frequency, setFrequency] = useState(defaults.frequency);
  const offered = SECTIONS.filter((s) => s.value !== "revenue" || manager || defaults.sections.includes("revenue"));
  const to = [...people.map((p) => ({ value: `member:${p.value}`, label: p.label })), ...channels.map((c) => ({ value: `destination:${c.value}`, label: c.label }))];
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={buttonClass({ variant })}>
        {editing ? null : <Icon name="mail" />} {label}
      </DialogTrigger>
      <DialogContent>
        <ActionForm
          action={make}
          className="growth-stack"
          onSuccess={(state) => {
            toast(state.notice ?? "Saved.", { tone: "success" });
            setOpen(false);
            const href = (state as { href?: string }).href;
            if (href) router.push(href);
          }}
        >
          <DialogTitle>{editing ? "Change the email" : "Send results by email"}</DialogTitle>
          <DialogDescription>Words and figures, no pictures, on a schedule. Each reader can stop it with one press.</DialogDescription>
          <Field label="Name" required>
            <Input name="name" maxLength={80} required defaultValue={defaults.name} placeholder="Monday numbers" />
          </Field>
          <CheckboxGroup legend="What it holds" name="sections" orientation="horizontal" options={offered} value={sections} onValueChange={setSections} />
          {reports.length || defaults.reports?.length ? (
            <>
              <input type="hidden" name="riders" value="1" />
              <Field label="Saved reports" hint="Up to 10: each one's top rows, and a link to its CSV for the mail's period. A report that names people cannot be mailed." optional>
                <MultiSelect name="reports" options={[...reports]} defaultValue={defaults.reports ?? []} max={10} />
              </Field>
            </>
          ) : null}
          <Switch name="fold_small" value="on" defaultChecked={defaults.foldSmall} label="Fold rows under 5 visitors" />
          <span className="growth-actions">
            <Field label="Site">
              <Select name="site" defaultValue={defaults.site}>
                {sites.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </Field>
          </span>
          <span className="growth-actions">
            <Field label="When">
              <Select name="frequency" value={frequency} onChange={(e) => setFrequency(e.currentTarget.value as "weekly" | "monthly")}>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly, on the 1st</option>
              </Select>
            </Field>
            {frequency === "weekly" ? (
              <Field label="On">
                <Select name="weekday" defaultValue={String(defaults.weekday)}>
                  {DAYS.map((d, i) => (
                    <option key={d} value={String(i + 1)}>
                      {d}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            <Field label={`At, ${timeZone}`}>
              <Select name="hour" defaultValue={String(defaults.hour)}>
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={String(h)}>{`${String(h).padStart(2, "0")}:00`}</option>
                ))}
              </Select>
            </Field>
          </span>
          {problem && <p>{problem} <Link asChild><NextLink href={configured ? "/settings/sending#senders" : "/settings/sending#services"}>Check setup</NextLink></Link></p>}
          <Field label={editing ? "Add people" : "To"} hint={manager ? `People who can use ${HEAD.place}, channels, or up to 10 outside addresses typed in.` : `People who can use ${HEAD.place}, or channels.`}>
            <TagInput name="to" onValueChange={setRecipients} options={to} allowCustom={manager} />
          </Field>
          {senders.length ? (
            <Field label="From">
              <Select name="sender" defaultValue={defaults.sender}>
                <option value="">The default sender</option>
                {senders.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {manager && shares.length ? (
            <Field label="Outside addresses open" hint="Their button: a live shared link, or none.">
              <Select name="share" defaultValue={defaults.share}>
                <option value="">No button</option>
                {shares.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <DialogFooter>
            <DialogClose className={buttonClass({ variant: "ghost" })}>Cancel</DialogClose>
            <Button type="submit" variant="primary" disabled={!editing && !!problem && !channel}>
              {editing ? "Save" : "Save and start"}
            </Button>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
