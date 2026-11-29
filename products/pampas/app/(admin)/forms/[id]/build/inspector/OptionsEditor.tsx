"use client";

import { GripVertical, Plus, Trash2 } from "lucide-react";
import type { Field, Option } from "@codefoxai/pampas-core";
import { Fieldset } from "@/packages/brand/react/FormLayout";
import { Button, IconButton, Label } from "@/packages/brand/react/controls";
import { Input } from "@/components/ui/input";
import { removeOption, updateField } from "@/lib/builder/commands";
import type { Command, IssuesByPath } from "@/lib/builder/types";
import { InlineIssues, issueProps } from "./issues";
import { useLiveText } from "./live-text";

function newId(): string {
  return crypto.randomUUID().slice(0, 8);
}

/** An option's words, saved as they are typed (see useLiveText). */
function OptionLabelInput({
  id,
  value,
  issueAttrs,
  onCommit,
  ...props
}: {
  id: string;
  "aria-label": string;
  value: string;
  issueAttrs: ReturnType<typeof issueProps>;
  onCommit: (label: string) => void;
}) {
  const { draft, setDraft, flush } = useLiveText(value, onCommit);
  return (
    <Input
      {...props}
      id={id}
      spellCheck
      value={draft}
      {...issueAttrs}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={flush}
    />
  );
}

export function OptionsEditor({
  field,
  pathPrefix,
  issuesByPath,
  dispatch,
  slot = "options",
  legend = "Options",
  itemLabel = "Option",
}: {
  field: Field;
  pathPrefix: string;
  issuesByPath: IssuesByPath;
  dispatch: (command: Command | null) => void;
  // Matrix reuses this editor for its two other option lists — same shape, same
  // validation paths, so the only difference is which key on the field it writes.
  slot?: "options" | "rows" | "columns";
  legend?: string;
  itemLabel?: string;
}) {
  const options = field[slot] ?? [];
  // Picture choice is the one type whose options carry an image; every other choice type
  // ignores imageUrl entirely, so the second input only appears where it means something.
  const withImages = slot === "options" && field.type === "picture_choice";

  function save(next: Option[]) {
    dispatch(updateField(field.id, { [slot]: next }));
  }

  return (
    <Fieldset legend={legend} className="border-t border-border pt-4">
      <div className="space-y-2">
        {options.map((option, index) => {
          const optionIssues = issuesByPath[`${pathPrefix}.${slot}.${index}.label`] ?? [];
          const imageIssues = issuesByPath[`${pathPrefix}.${slot}.${index}.imageUrl`] ?? [];
          const labelId = `${field.id}-${slot}-${option.id}`;
          const imageId = `${field.id}-image-${option.id}`;
          return (
            <div key={option.id} className="space-y-1">
              <div className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-flex size-8 shrink-0 items-center justify-center text-muted"
                >
                  <GripVertical aria-hidden="true" className="size-4" />
                </span>
                <Label htmlFor={labelId} className="sr-only">
                  {itemLabel} {index + 1}
                </Label>
                <OptionLabelInput
                  id={labelId}
                  aria-label={`${itemLabel} ${index + 1}`}
                  value={option.label}
                  issueAttrs={issueProps(labelId, optionIssues)}
                  onCommit={(label) => save(options.map((item) => (
                    item.id === option.id ? { ...item, label } : item
                  )))}
                />
                <IconButton
                  type="button"
                  variant="ghost"
                  aria-label={`Delete ${itemLabel.toLowerCase()} ${index + 1}`}
                  // a choice option can be named by logic conditions, which go with it
                  onClick={() => (slot === "options"
                    ? dispatch(removeOption(field.id, option.id))
                    : save(options.filter((item) => item.id !== option.id)))}
                >
                  <Trash2 aria-hidden="true" className="size-4" />
                </IconButton>
              </div>
              {withImages ? (
                <div className="pl-[38px]">
                  <Input
                    key={`${option.id}:image:${option.imageUrl ?? ""}`}
                    id={imageId}
                    aria-label={`Image URL for ${itemLabel.toLowerCase()} ${index + 1}`}
                    placeholder="https://… image URL"
                    defaultValue={option.imageUrl ?? ""}
                    {...issueProps(imageId, imageIssues)}
                    onBlur={(event) => {
                      const next = event.currentTarget.value.trim();
                      if (next === (option.imageUrl ?? "")) return;
                      save(options.map((item) => (
                        item.id === option.id
                          ? { ...item, imageUrl: next === "" ? undefined : next }
                          : item
                      )));
                    }}
                  />
                  <InlineIssues inputId={imageId} issues={imageIssues} />
                </div>
              ) : null}
              <InlineIssues inputId={labelId} issues={optionIssues} />
            </div>
          );
        })}
      </div>
      <InlineIssues inputId={`${field.id}-${slot}`} issues={issuesByPath[`${pathPrefix}.${slot}`] ?? []} />
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={() => save([...options, { id: newId(), label: `${itemLabel} ${options.length + 1}` }])}
      >
        <Plus aria-hidden="true" className="size-3.5" />
        Add {itemLabel.toLowerCase()}
      </Button>
    </Fieldset>
  );
}
