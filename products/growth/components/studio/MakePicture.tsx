"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, refused } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { PICTURE_COPY, PICTURE_LIMITS, PICTURE_REFUSE, type PictureShape } from "@/lib/studio/words";
import type { LibraryImage } from "@/components/email-editor/Palette";
import { useAttempt } from "./attempt";

/**
 * Make a picture, in the image library (DESIGN 4.8, decision D7): drawn only while Foxden Admin's gateway would make one.
 * The person describes it and picks a shape; the picture lands in the library marked as made with AI and goes in the
 * email, its description as its alt text. Nothing else is saved until the email is.
 */
export function MakePicture({
  make,
  onMade,
  shapes = ["wide", "square", "tall"],
  seed,
  label = PICTURE_COPY.open,
  goes = "email",
  variant = "secondary",
}: {
  make: (input: { description: string; shape: PictureShape; attempt?: string }) => Promise<ActionState & { image?: LibraryImage; attempt?: string; keepAttempt?: boolean }>;
  onMade: (image: LibraryImage) => void;
  /** The shapes its place offers, the first chosen (studio-2, DESIGN 4.9). */
  shapes?: readonly PictureShape[];
  /** A studio draft's picture idea: the description and shape to start from. */
  seed?: { description: string; shape: PictureShape } | null;
  /** The button's words ("Make it" on an idea). */
  label?: string;
  /** Where the made picture goes, as the drawer says it. */
  goes?: keyof typeof PICTURE_COPY.goes;
  variant?: "secondary" | "ghost" | "primary";
}) {
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState(seed?.description ?? "");
  const firstShape = seed && shapes.includes(seed.shape) ? seed.shape : shapes[0]!;
  const [shape, setShape] = useState<PictureShape>(firstShape);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One ask's id, kept while its outcome is unknown, so a second press finds the first's picture (never a second bill).
  const { attempt, renew, answered } = useAttempt();
  const run = async () => {
    setWorking(true);
    setError(null);
    // An ask that never got through comes back naming no attempt, so the id is kept and the next press finds the first's.
    const done = await answerOf(make({ description, shape, attempt }));
    setWorking(false);
    answered(done);
    if (done.error || !done.image) {
      setError(refused(done, PICTURE_REFUSE.failed));
      return;
    }
    onMade(done.image);
    setDescription(seed?.description ?? "");
    setOpen(false);
  };
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant={variant}
        onClick={() => {
          // Each opening starts from the place's first shape (or the idea's).
          setShape(shapes.includes(shape) ? shape : firstShape);
          setOpen(true);
        }}
      >
        <Icon name="sparkles" />
        {label}
      </Button>
      <Drawer open={open} onClose={() => !working && setOpen(false)} size="md">
        <DrawerHeader title={PICTURE_COPY.title} subtitle={PICTURE_COPY.goes[goes]} />
        <form
          className="growth-stack growth-sheet-body"
          onSubmit={(event) => {
            event.preventDefault();
            if (!working) void run();
          }}
        >
          {error ? (
            <Alert tone="danger" live="assertive">
              {error}
            </Alert>
          ) : null}
          <Field label={PICTURE_COPY.describe} required hint={PICTURE_COPY.hint}>
            <Textarea
              name="description"
              rows={4}
              autoGrow
              maxRows={10}
              maxLength={PICTURE_LIMITS.description}
              showCount
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
                renew();
              }}
            />
          </Field>
          {shapes.length > 1 ? (
            <Field label={PICTURE_COPY.shape}>
              <Segmented
                label={PICTURE_COPY.shape}
                name="shape"
                value={shape}
                onValueChange={(v) => {
                  setShape(v as PictureShape);
                  renew();
                }}
                options={shapes.map((value) => ({ value, label: PICTURE_COPY.shapeLabel[value] }))}
              />
            </Field>
          ) : (
            <p className="growth-muted">{`${PICTURE_COPY.shape}: ${PICTURE_COPY.shapeLabel[shapes[0]!]}`}</p>
          )}
          <div className="growth-actions">
            <Button type="submit" variant="primary" loading={working} disabled={!description.trim()}>
              {working ? PICTURE_COPY.making : PICTURE_COPY.make}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={working}>
              Cancel
            </Button>
          </div>
        </form>
      </Drawer>
    </>
  );
}
