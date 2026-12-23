"use client";

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { checkImageUrl, checkUrl, type Field, type FormDefinition, type Issue, type Screen } from "@codefoxai/pampas-core";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Fieldset } from "@/packages/brand/react/FormLayout";
import { Button, IconButton, Label, Select, Textarea } from "@/packages/brand/react/controls";
import { Input } from "@/components/ui/input";
import { updateScreen } from "@/lib/builder/commands";
import type { Command, IssuesByPath } from "@/lib/builder/types";
import { bookingEndAction, type BookingEnd } from "../booking-actions";
import { ImageUpload } from "./ImageUpload";
import { InlineIssues, issueProps, type InspectorIssue } from "./issues";
import { useLiveText } from "./live-text";

const PARAM_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function optional(raw: string): string | undefined {
  return raw === "" ? undefined : raw;
}

/** The url policy's verdict as an issue, worded by its code like the definition's own. */
function policyIssueFor(raw: string | undefined, dev: boolean): Issue | null {
  const code = raw ? checkUrl(raw, dev) : null;
  return code ? { path: "redirectUrl", code, message: code } : null;
}

function UrlInput({
  value,
  dev,
  issues,
  onCommit,
}: {
  value?: string;
  dev: boolean;
  issues: Issue[];
  onCommit: (value: string | undefined) => void;
}) {
  // An address goes into the definition only once it is one the form can use.
  const { draft, setDraft, flush } = useLiveText(
    value ?? "",
    (next) => onCommit(optional(next)),
    (next) => next === "" || policyIssueFor(next, dev) === null,
  );
  const policyIssue = policyIssueFor(draft, dev);
  const shown = [...(policyIssue ? [policyIssue] : []), ...issues];

  return (
    <div className="space-y-1.5">
      <Label htmlFor="screen-redirect-url">Redirect URL</Label>
      <Input
        id="screen-redirect-url"
        type="url"
        value={draft}
        {...issueProps("screen-redirect-url", shown)}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={flush}
      />
      <InlineIssues inputId="screen-redirect-url" issues={shown} />
    </div>
  );
}

function ScreenText({
  id,
  label,
  value,
  multiline = false,
  url = false,
  issues,
  onCommit,
}: {
  id: string;
  label: string;
  value?: string;
  multiline?: boolean;
  /** An address: saved only once it reads as one, like the page cover. */
  url?: boolean;
  issues: Issue[];
  onCommit: (value: string | undefined) => void;
}) {
  const { draft, setDraft, flush } = useLiveText(
    value ?? "",
    (next) => onCommit(optional(next)),
    (next) => !url || next === "" || URL.canParse(next) || !checkImageUrl(next, false),
  );
  const props = {
    id,
    value: draft,
    ...issueProps(id, issues),
    onBlur: flush,
  };
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {multiline ? (
        <Textarea {...props} onChange={(event) => setDraft(event.currentTarget.value)} />
      ) : (
        <Input {...props} type={url ? "url" : undefined} spellCheck={!url} onChange={(event) => setDraft(event.currentTarget.value)} />
      )}
      <InlineIssues inputId={id} issues={issues} />
    </div>
  );
}

function nextParamName(taken: Set<string>): string {
  if (!taken.has("param")) return "param";
  for (let suffix = 2; ; suffix += 1) {
    if (!taken.has(`param_${suffix}`)) return `param_${suffix}`;
  }
}

function RedirectParamRow({
  index,
  param,
  fieldKey,
  fields,
  otherNames,
  issues,
  onRename,
  onRetarget,
  onRemove,
}: {
  index: number;
  param: string;
  fieldKey: string;
  fields: Field[];
  otherNames: string[];
  issues: InspectorIssue[];
  onRename: (name: string) => void;
  onRetarget: (key: string) => void;
  onRemove: () => void;
}) {
  const [draftIssue, setDraftIssue] = useState<string | null>(null);
  const inputId = `redirect-param-${index}`;
  const shown = [...(draftIssue ? [draftIssue] : []), ...issues];

  function check(value: string): string | null {
    if (!PARAM_PATTERN.test(value)) return "Use letters, numbers, - or _ (up to 64).";
    if (otherNames.includes(value)) return "Parameter name already used.";
    return null;
  }

  return (
    <div className="flex items-start gap-1.5">
      <div className="min-w-0 flex-1 space-y-1">
        <Input
          id={inputId}
          aria-label={`Parameter ${index + 1} name`}
          className="font-mono"
          defaultValue={param}
          {...issueProps(inputId, shown)}
          onChange={(event) => setDraftIssue(check(event.currentTarget.value))}
          onBlur={(event) => {
            const value = event.currentTarget.value;
            if (value === param || check(value) !== null) return;
            onRename(value);
          }}
        />
        <InlineIssues inputId={inputId} issues={shown} />
      </div>
      <div className="min-w-0 flex-1">
        <Select
          aria-label={`Parameter ${index + 1} field`}
          value={fieldKey}
          onChange={(event) => onRetarget(event.currentTarget.value)}
        >
          {fields.map((field) => (
            <option key={field.id} value={field.key}>
              {field.label} ({field.key})
            </option>
          ))}
        </Select>
      </div>
      <IconButton
        type="button"
        variant="ghost"
        aria-label={`Remove parameter ${index + 1}`}
        onClick={onRemove}
      >
        <Trash2 aria-hidden="true" className="size-4" />
      </IconButton>
    </div>
  );
}

function RedirectParamsEditor({
  def,
  params,
  messages,
  onCommit,
}: {
  def: FormDefinition;
  params: Record<string, string>;
  messages: (suffix: string) => Issue[];
  onCommit: (redirectParams: Record<string, string>) => void;
}) {
  const entries = Object.entries(params);

  function commit(next: Array<[string, string]>) {
    onCommit(Object.fromEntries(next));
  }

  return (
    <Fieldset legend="Forward answers" className="border-t border-border pt-4">
      <p className="text-xs text-muted">
        Parameters are added to the redirect URL as ?param=answer.
      </p>
      {entries.map(([param, fieldKey], index) => (
        <RedirectParamRow
          key={param}
          index={index}
          param={param}
          fieldKey={fieldKey}
          fields={def.fields}
          otherNames={entries.filter(([name]) => name !== param).map(([name]) => name)}
          issues={messages(`redirectParams.${param}`)}
          onRename={(name) => commit(entries.map(([p, k]): [string, string] => (
            p === param ? [name, k] : [p, k]
          )))}
          onRetarget={(key) => commit(entries.map(([p, k]): [string, string] => (
            p === param ? [p, key] : [p, k]
          )))}
          onRemove={() => commit(entries.filter(([p]) => p !== param))}
        />
      ))}
      <Button
        type="button"
        variant="ghost"
        disabled={def.fields.length === 0}
        onClick={() => {
          const first = def.fields[0];
          if (!first) return;
          commit([
            ...entries,
            [nextParamName(new Set(entries.map(([p]) => p))), first.key],
          ]);
        }}
      >
        <Plus aria-hidden="true" className="size-4" />
        Add parameter
      </Button>
    </Fieldset>
  );
}

/** An address with nothing after it: a booking link is the same one whatever it carries. */
const bare = (url: string | undefined) => (url && URL.canParse(url) ? `${new URL(url).origin}${new URL(url).pathname}` : undefined);

/**
 * Where a finished form leaves somebody: on this screen, at an address, or picking a time with the person editing, whose
 * booking links in Meetings are offered once they arrive. Without any, the address alone, as ever.
 */
function WhereNext({
  def,
  current,
  dev,
  messages,
  formId,
  save,
}: {
  def: FormDefinition;
  current: Partial<Screen>;
  dev: boolean;
  messages: (suffix: string) => Issue[];
  formId?: string;
  save: (patch: Partial<Screen>) => void;
}) {
  const [booking, setBooking] = useState<BookingEnd | null>(null);
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!formId) return;
    let live = true;
    bookingEndAction(formId).then((end) => live && setBooking(end), () => {});
    return () => {
      live = false;
    };
  }, [formId]);
  const choices = booking?.choices.filter((choice) => checkUrl(choice.url, dev) === null) ?? [];
  const chosen = choices.find((choice) => bare(choice.url) === bare(current.redirectUrl));
  const where = chosen ? chosen.url : current.redirectUrl || typing ? "address" : "here";

  return (
    <>
      {choices.length > 0 ? (
        <div className="space-y-1.5">
          <Label htmlFor="screen-next">After they answer</Label>
          <Select
            id="screen-next"
            value={where}
            aria-describedby={chosen ? "screen-next-says" : undefined}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setTyping(next === "address");
              if (next === "address" && !chosen) return;
              save({ redirectUrl: next === "here" || next === "address" ? undefined : next, redirectParams: undefined });
            }}
          >
            <option value="here">Show this screen</option>
            {choices.map((choice) => (
              <option key={choice.url} value={choice.url}>
                Pick a time: {choice.title}, {choice.durationMin} min
              </option>
            ))}
            <option value="address">Go to an address</option>
          </Select>
          {chosen ? (
            <p id="screen-next-says" className="text-xs text-muted">
              {booking?.known
                ? "They type nothing again, and the meeting is on their lead in Customers."
                : "They type their name and email there. When this form's responses become leads by themselves, they do not."}
            </p>
          ) : null}
        </div>
      ) : null}
      {choices.length === 0 || where === "address" ? (
        <>
          <UrlInput
            value={current.redirectUrl}
            dev={dev}
            issues={messages("redirectUrl")}
            onCommit={(redirectUrl) => save({ redirectUrl })}
          />
          {current.redirectUrl ? (
            <RedirectParamsEditor
              def={def}
              params={current.redirectParams ?? {}}
              messages={messages}
              onCommit={(redirectParams) => save({ redirectParams })}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}

export function ScreenInspector({
  def,
  screen,
  issuesByPath,
  dispatch,
  dev = false,
  formId,
}: {
  def: FormDefinition;
  screen: "welcome" | "thankYou";
  issuesByPath: IssuesByPath;
  dispatch: (command: Command | null) => void;
  dev?: boolean;
  /** Where cover uploads go; without it the cover is URL-only. */
  formId?: string;
}) {
  const value: Screen | undefined = def.screens[screen];
  const pathPrefix = `screens.${screen}`;
  const messages = (suffix: string) => issuesByPath[`${pathPrefix}.${suffix}`] ?? [];

  if (screen === "welcome" && !value) {
    return (
      <div className="space-y-3">
        <SectionHead as="h3" title="Welcome screen" />
        <p className="text-sm text-muted">This form starts directly on its first page.</p>
        <Button
          type="button"
          variant="primary"
          onClick={() => dispatch(updateScreen("welcome", { title: "Welcome" }))}
        >
          Add welcome screen
        </Button>
      </div>
    );
  }

  const current = value ?? {};
  function save(patch: Partial<Screen>) {
    dispatch(updateScreen(screen, patch));
  }

  return (
    <div className="space-y-4">
      <div>
        <SectionHead
          as="h3"
          title={screen === "welcome" ? "Welcome screen" : "Thank-you screen"}
          aside={`Shown ${screen === "welcome" ? "before page one" : "after submission"}.`}
        />
      </div>
      {/* Text reaches the definition as it is typed (useLiveText). */}
      <ScreenText
        key={`${screen}-title`}
        id={`${screen}-title`}
        label="Title"
        value={current.title}
        issues={messages("title")}
        onCommit={(title) => save({ title })}
      />
      <ScreenText
        key={`${screen}-message`}
        id={`${screen}-message`}
        label="Message"
        multiline
        value={current.message}
        issues={messages("message")}
        onCommit={(message) => save({ message })}
      />
      <ScreenText
        key={`${screen}-cover`}
        id={`${screen}-cover`}
        label="Cover image URL"
        url
        value={current.coverImage}
        issues={messages("coverImage")}
        onCommit={(coverImage) => save({ coverImage })}
      />
      <ImageUpload
        formId={formId}
        label="Cover image"
        value={current.coverImage}
        onChange={(coverImage) => save({ coverImage })}
      />
      {screen === "thankYou" ? (
        <>
          <WhereNext key={String(dev)} def={def} current={current} dev={dev} messages={messages} formId={formId} save={save} />
        </>
      ) : (
        <Button
          type="button"
          variant="danger"
          onClick={() => dispatch(updateScreen("welcome", null))}
        >
          Remove welcome
        </Button>
      )}
    </div>
  );
}
