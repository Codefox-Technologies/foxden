"use client";
import { useEffect, useState, type FormEvent } from "react";
import { Button, buttonClass, Select } from "@brand/react/controls";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@brand/react/Dialog";
import { Field } from "@brand/react/Form";
import { Input } from "@brand/react/inputs";
import { TagInput } from "@brand/react/TagInput";
import { Alert } from "@brand/react/Notice";

/**
 * One dialog for every way a term is written: adding one, editing one,
 * accepting a suggestion with corrections, and merging one term into another.
 * It only collects the words; the panel decides what the save does, and the
 * server's validation (lib/glossary.ts) has the last word.
 */

export interface TermDraft {
  term: string;
  soundsLike: string[];
  note: string;
}

export type TermDialogMode =
  | { kind: "add" }
  | { kind: "edit"; original: string }
  | { kind: "accept"; variantsOf?: string }
  | { kind: "merge"; from: string; into: string[] };

interface Props {
  open: boolean;
  mode: TermDialogMode;
  initial: TermDraft;
  limits: { termMax: number; variantsMax: number; noteMax: number };
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (draft: TermDraft, mergeInto?: string) => void;
}

const TITLES: Record<TermDialogMode["kind"], string> = {
  add: "Add a term",
  edit: "Edit term",
  accept: "Accept suggestion",
  merge: "Merge into another term",
};

export function GlossaryTermDialog({ open, mode, initial, limits, busy, error, onClose, onSubmit }: Props) {
  const [draft, setDraft] = useState<TermDraft>(initial);
  const [into, setInto] = useState("");

  useEffect(() => {
    if (open) {
      setDraft(initial);
      setInto(mode.kind === "merge" ? (mode.into[0] ?? "") : "");
    }
    // Reset on each opening only: `initial` is a fresh object every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(
      { term: draft.term.trim(), soundsLike: draft.soundsLike.map((v) => v.trim()).filter(Boolean), note: draft.note.trim() },
      mode.kind === "merge" ? into : undefined,
    );
  };

  const variantsOnly = mode.kind === "accept" && !!mode.variantsOf;
  const description =
    mode.kind === "merge"
      ? `“${mode.from}” becomes a form of the term you pick: the transcript corrects it to that term, and its meetings count toward it.`
      : variantsOnly
        ? `These forms were heard for “${mode.variantsOf}”. Accepting adds them to its “sounds like” list.`
        : "Notes are written with this spelling, and the transcript corrects each “sounds like” form to it: whole words only.";

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogTitle>{TITLES[mode.kind]}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
          {mode.kind === "merge" ? (
            <Field label="Merge into">
              <Select value={into} onChange={(e) => setInto(e.target.value)} required>
                {mode.into.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <>
              <Field label="Term" hint="Spelled the way your organization spells it." required>
                <Input
                  value={draft.term}
                  maxLength={limits.termMax}
                  readOnly={variantsOnly}
                  onChange={(e) => setDraft({ ...draft, term: e.target.value })}
                  placeholder="e.g. Codefox"
                />
              </Field>
              <Field
                label="Sounds like"
                hint={`How speech recognition gets it wrong. Press Enter after each, up to ${limits.variantsMax}.`}
              >
                <TagInput
                  value={draft.soundsLike}
                  max={limits.variantsMax}
                  onValueChange={(soundsLike) => setDraft({ ...draft, soundsLike })}
                />
              </Field>
              {!variantsOnly && (
                <Field label="Note" optional hint="What it is, for whoever reads the glossary.">
                  <Input
                    value={draft.note}
                    maxLength={limits.noteMax}
                    onChange={(e) => setDraft({ ...draft, note: e.target.value })}
                  />
                </Field>
              )}
            </>
          )}
          {error && <Alert tone="danger">{error}</Alert>}
          <DialogFooter>
            <DialogClose className={buttonClass()}>Cancel</DialogClose>
            <Button
              type="submit"
              variant="primary"
              loading={busy}
              disabled={mode.kind === "merge" ? !into : !draft.term.trim()}
            >
              {mode.kind === "accept" ? "Accept" : mode.kind === "merge" ? "Merge" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
