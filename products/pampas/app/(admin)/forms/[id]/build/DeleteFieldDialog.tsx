"use client";

import { useId } from "react";
import type { Field, FormDefinition } from "@codefoxai/pampas-core";
import { SubHead } from "@/packages/brand/react/Card";
import { Button } from "@/packages/brand/react/controls";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/packages/brand/react/Dialog";
import {
  describeRule,
  type FieldReferences,
  type SourceKind,
  type SourceReferences,
} from "@/lib/builder/refs";

/*
 * "This is referenced elsewhere — here is what deleting it changes", for a
 * field and for a hidden field or variable. The two were one dialog written
 * twice; a field has one more kind of reference (redirect parameters), which
 * is the only thing the source version lacked.
 */
function DeleteReferencedDialog({
  definition,
  title,
  noun,
  refs,
  onConfirm,
  onCancel,
}: {
  definition: FormDefinition;
  title: string;
  noun: string;
  refs: SourceReferences & { redirects?: FieldReferences["redirects"] };
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const ruleIds = [...new Set(refs.rules.map((reference) => reference.ruleId))];
  const rules = ruleIds.flatMap((ruleId) => {
    const rule = definition.logic.find((item) => item.id === ruleId);
    return rule ? [rule] : [];
  });
  const redirects = refs.redirects ?? [];

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          This {noun} is referenced elsewhere. Deleting it will update the references below.
        </DialogDescription>

        {rules.length > 0 ? (
          <section aria-labelledby={`${id}-rules`} className="mt-4">
            <SubHead id={`${id}-rules`}>
              Rules that will change
            </SubHead>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-fg">
              {rules.map((rule) => (
                <li key={rule.id}>{describeRule(rule, definition)}</li>
              ))}
            </ul>
          </section>
        ) : null}

        {refs.pipes.length > 0 ? (
          <section aria-labelledby={`${id}-pipes`} className="mt-4">
            <SubHead id={`${id}-pipes`}>
              Piped copy warnings
            </SubHead>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted">
              {refs.pipes.map(({ location }) => (
                <li key={location}>
                  <span className="font-mono text-xs text-fg">{location}</span> will render the
                  fallback
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {redirects.length > 0 ? (
          <section aria-labelledby={`${id}-redirects`} className="mt-4">
            <SubHead id={`${id}-redirects`}>
              Redirect parameters that will be removed
            </SubHead>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted">
              {redirects.map(({ location, param }) => (
                <li key={location}>
                  <span className="font-mono text-xs text-fg">{location}</span> stops forwarding
                  ?{param}=
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <DialogFooter>
          {/* Cancel holds the focus, as the library's ConfirmDialog does for a destructive step. */}
          <Button type="button" variant="secondary" data-autofocus="" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" variant="danger" onClick={onConfirm}>
            Delete {noun}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteFieldDialog({
  field,
  ...rest
}: {
  definition: FormDefinition;
  field: Field;
  refs: FieldReferences;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return <DeleteReferencedDialog {...rest} title={`Delete ${field.label}?`} noun="field" />;
}

const KIND_LABELS: Record<SourceKind, string> = {
  hidden: "hidden field",
  variable: "variable",
};

export function DeleteSourceDialog({
  kind,
  name,
  ...rest
}: {
  definition: FormDefinition;
  kind: SourceKind;
  name: string;
  refs: SourceReferences;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const noun = KIND_LABELS[kind];
  return <DeleteReferencedDialog {...rest} title={`Delete ${noun} ${name}?`} noun={noun} />;
}
