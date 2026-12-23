"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { TagInput } from "@/packages/brand/react/TagInput";
import { toast } from "@/packages/brand/react/Toaster";
import type { RoutineState } from "@/app/(app)/studio/routines/actions";
import { DRAFT_LIMITS, ROUTINE_LIMITS, zonePlace } from "@/lib/studio/words";
import { TimeInput } from "@/packages/brand/react/DateField";

export interface RoutineValues {
  name: string;
  brief: string;
  kind: "monthly" | "weekly" | "after_meeting";
  day: number;
  weekday: number;
  time: string;
  titleHas: string;
  dailyCap: number;
  timeZone: string | null;
  calls: boolean;
  meetings: boolean;
  pages: Array<{ value: string; label: string }>;
  start: string;
  makes: "email" | "post" | "page";
  /** "series" goes with seriesId. */
  postTo: "accounts" | "series";
  accountIds: string[];
  seriesId: string;
  formId: string;
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** Its city, then its region ("New York, America"); "UTC" as it is. */
const zoneLabel = (z: string) => (z.includes("/") ? `${zonePlace(z)}, ${z.slice(0, z.indexOf("/")).replace(/_/g, " ")}` : z);

export function RoutineForm({
  values,
  save,
  readOnly,
  sources,
  starts,
  searchPages,
  places,
}: {
  values: RoutineValues;
  save: (prev: RoutineState, form: FormData) => Promise<RoutineState>;
  readOnly: boolean;
  sources: { calls: boolean; meetings: boolean; pages: boolean };
  starts: { templates: Array<{ value: string; label: string }>; topics: Array<{ value: string; label: string }> };
  searchPages: (q: string) => Promise<Array<{ value: string; label: string; detail?: string }>>;
  /** The company's accounts that can post, the series with a day of the week, the live sign-up forms. */
  places?: { accounts: Array<{ value: string; label: string }>; series: Array<{ value: string; label: string }>; forms: Array<{ value: string; label: string }> };
}) {
  const router = useRouter();
  const [kind, setKind] = useState(values.kind);
  const [makes, setMakes] = useState(values.makes);
  const [postTo, setPostTo] = useState(values.postTo);
  const [zone, setZone] = useState(values.timeZone ?? "UTC");
  const [zones, setZones] = useState<string[]>(values.timeZone ? [values.timeZone] : ["UTC"]);
  // The browser's own zone, once it can be read: a new routine's default.
  useEffect(() => {
    const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
    const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
    setZones([...new Set([...(values.timeZone ? [values.timeZone] : []), own, ...all, "UTC"])]);
    if (!values.timeZone && own) setZone(own);
  }, [values.timeZone]);
  return (
    <ActionForm
      action={save}
      onSuccess={(state) => {
        if (state.href) router.push(state.href);
        else {
          toast(state.notice ?? "Saved.", { tone: "success" });
          router.refresh();
        }
      }}
      footer={readOnly ? undefined : <FormActions><SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">Save the routine</SubmitButton></FormActions>}
    >
      <fieldset className="fx-fieldset growth-stack" disabled={readOnly}>
        <Field label="Name" required>
          <Input name="name" defaultValue={values.name} maxLength={ROUTINE_LIMITS.name} />
        </Field>
        {places ? (
          <Field label="What it makes">
            <Segmented
              label="What it makes"
              name="makes"
              value={makes}
              onValueChange={(v) => setMakes(v as RoutineValues["makes"])}
              options={[
                { value: "email", label: "Email" },
                { value: "post", label: "Post" },
                { value: "page", label: "Page" },
              ]}
            />
          </Field>
        ) : null}
        {places && makes === "post" ? (
          <div className="growth-stack">
            <Field label="Where it goes">
              <Segmented
                label="Where it goes"
                name="post_to"
                value={postTo}
                onValueChange={(v) => setPostTo(v as RoutineValues["postTo"])}
                options={[
                  { value: "accounts", label: "Accounts" },
                  { value: "series", label: "A series" },
                ]}
              />
            </Field>
            {postTo === "series" ? (
              <Field label="Series" hint="Each run fills its first empty week in the next two weeks; with none empty, it makes nothing.">
                <Select name="series_id" defaultValue={values.seriesId}>
                  {places.series.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <Field label="Accounts" hint="The company's accounts its posts are written for.">
                <TagInput name="account_ids" defaultValue={values.accountIds} options={places.accounts} allowCustom={false} max={10} />
              </Field>
            )}
          </div>
        ) : null}
        {places && makes === "page" ? (
          <Field label="Put a sign-up form on it" optional>
            <Select name="form_id" defaultValue={values.formId}>
              <option value="">No form</option>
              {places.forms.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="What to write" required hint="What each draft should say, as you would ask for it in the studio.">
          <Textarea name="brief" defaultValue={values.brief} rows={4} autoGrow maxRows={12} maxLength={DRAFT_LIMITS.brief} showCount />
        </Field>
        <Field label="When">
          <Segmented
            label="When"
            name="kind"
            value={kind}
            onValueChange={(v) => setKind(v as RoutineValues["kind"])}
            // After a meeting only while meetings can be read (and for a routine that already runs so, to show what
            // it is).
            options={[
              { value: "monthly", label: "Monthly" },
              { value: "weekly", label: "Weekly" },
              ...(sources.meetings || values.kind === "after_meeting" ? [{ value: "after_meeting", label: "After a meeting" }] : []),
            ]}
          />
        </Field>
        {kind === "monthly" ? (
          <div className="growth-routine-when-row">
            <Field label="Day of the month" hint="1 to 28: every month has one.">
              <Select name="day" defaultValue={String(values.day)}>
                {Array.from({ length: 28 }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </Select>
            </Field>
            <TimeInput label="Time" name="time" defaultValue={values.time} />
          </div>
        ) : kind === "weekly" ? (
          <div className="growth-routine-when-row">
            <Field label="Weekday">
              <Select name="weekday" defaultValue={String(values.weekday)}>
                {WEEKDAYS.map((d, i) => (
                  <option key={d} value={i + 1}>
                    {d}
                  </option>
                ))}
              </Select>
            </Field>
            <TimeInput label="Time" name="time" defaultValue={values.time} />
          </div>
        ) : (
          <div className="growth-stack">
            <Field label="Whose title has" required hint="Words a meeting's title must hold, any case, such as webinar.">
              <Input name="title_has" defaultValue={values.titleHas} maxLength={ROUTINE_LIMITS.titleHas} />
            </Field>
            <Field label="At most this many drafts a day" hint="1 to 10.">
              <Input name="daily_cap" type="number" min={1} max={10} defaultValue={String(values.dailyCap)} />
            </Field>
          </div>
        )}
        {kind !== "after_meeting" ? (
          <Field label="Time zone" hint="Its times are in this zone; yours unless you choose another.">
            <Select name="time_zone" value={zone} onChange={(e) => setZone(e.currentTarget.value)}>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {zoneLabel(z)}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <input type="hidden" name="time_zone" value={zone} />
        )}
        {/* Which sources this form drew: one it did not draw (switched off, or not connected) keeps what it had. */}
        <input type="hidden" name="sources_shown" value={[kind !== "after_meeting" && sources.calls ? "calls" : "", kind !== "after_meeting" && sources.meetings ? "meetings" : "", sources.pages ? "pages" : ""].filter(Boolean).join(",")} />
        {kind !== "after_meeting" && (sources.calls || sources.meetings) ? (
          <div className="growth-stack-tight">
            {sources.calls ? <Switch name="calls" defaultChecked={values.calls} label="Calls since the last run" /> : null}
            {sources.meetings ? <Switch name="meetings" defaultChecked={values.meetings} label="Meetings since the last run" /> : null}
          </div>
        ) : null}
        {sources.pages ? (
          <Field label="These pages, as they are at each run" hint="Up to five pages in Documents you can read.">
            <TagInput name="page_ids" defaultValue={values.pages.map((p) => p.value)} options={values.pages} loadOptions={(q) => searchPages(q)} allowCustom={false} max={5} />
          </Field>
        ) : null}
        {makes === "email" ? (
        <Field label="Start from">
          <Select name="start" defaultValue={values.start}>
            <option value="">Nothing</option>
            {starts.topics.length ? (
              <optgroup label="The last email on a topic">
                {starts.topics.map((t) => (
                  <option key={t.value} value={t.value}>
                    {`The last email on ${t.label}`}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {starts.templates.length ? (
              <optgroup label="Templates">
                {starts.templates.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>
        </Field>
        ) : null}
      </fieldset>
    </ActionForm>
  );
}

export function RoutineActions({ run, remove, canRun, name }: { run?: () => Promise<RoutineState>; remove: () => Promise<RoutineState>; canRun: boolean; name: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<"run" | "remove" | null>(null);
  return (
    <div className="growth-actions">
      {canRun && run ? (
        <Button
          loading={busy === "run"}
          onClick={async () => {
            setBusy("run");
            const done = await answerOf(run());
            setBusy(null);
            toast(done.error ?? done.notice ?? "Queued.", { tone: done.error ? "danger" : "success" });
            router.refresh();
          }}
        >
          Run now
        </Button>
      ) : null}
      <Button
        variant="secondary"
        leading={<Icon name="trash-2" />}
        loading={busy === "remove"}
        onClick={async () => {
          if (!(await confirm({ title: `Remove ${name}?`, message: "It makes no more drafts. The drafts it made stay yours.", confirmLabel: "Remove", tone: "danger" }))) return;
          setBusy("remove");
          const done = await answerOf(remove());
          setBusy(null);
          if (done.error) return void toast(done.error, { tone: "danger" });
          toast(`${name} is removed.`, { tone: "success" });
          router.push(done.href ?? "/studio");
        }}
      >
        Remove
      </Button>
    </div>
  );
}

/** For its owner or a manager. */
export function RoutineSwitch({ on, name, toggle, bare = false }: { on: boolean; name: string; toggle: (on: boolean) => Promise<RoutineState>; /** The switch alone, its state in its name only (a narrow column). */ bare?: boolean }) {
  const router = useRouter();
  const [checked, setChecked] = useState(on);
  return (
    <Switch
      label={bare ? undefined : checked ? "On" : "Off"}
      aria-label={`${name}: ${checked ? "on" : "off"}`}
      checked={checked}
      onCheckedChange={async (next) => {
        setChecked(next);
        const done = await answerOf(toggle(next));
        if (done.error) {
          setChecked(!next);
          toast(done.error, { tone: "danger" });
        } else toast(`${name} is ${next ? "on" : "off"}.`, { tone: "success" });
        router.refresh();
      }}
    />
  );
}
