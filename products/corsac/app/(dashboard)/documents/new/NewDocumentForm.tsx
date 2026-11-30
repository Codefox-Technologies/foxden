"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { guard } from "@/lib/attempt";
import { Button, Card } from "@/packages/brand/react/controls";
import { CardBody, CardFooter } from "@/packages/brand/react/Card";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { Field } from "@/packages/brand/react/Form";
import { Fox, type FoxGesture } from "@/packages/brand/react/Fox";
import { FILE_EGG } from "@/packages/brand/react/fox-eggs";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { createDocumentAction, type UploadState } from "../actions";
import styles from "./upload.module.css";

/** "Contract v3 (signed).pdf" → "Contract v3 (signed)" — the default name. */
function nameFromFile(filename: string) {
  return filename.replace(/\.pdf$/i, "").trim() || filename;
}

/** lib/documents/service.ts' MAX_UPLOAD_BYTES; the server says the same if this is bypassed. */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** A refusal of the title or the file is said there; one of the whole upload, or a failed request, above the form and in a toast. */
const upload = guard("Could not upload the document", createDocumentAction, (s) => Boolean(s.field));

/**
 * Upload → createDocument → redirect to the builder, on one centred card.
 * The library's FileDrop takes a drop, a paste, a pick or (here) a click
 * anywhere on it, refuses anything that is not a PDF or is over 25 MB where
 * it happened, and keeps the file in the form's own input, so the server
 * action receives it as an ordinary post. A refusal is said in the field it
 * belongs to: the server's PDF refusals (unreadable, encrypted) in the drop
 * zone, a blank name under the name, anything else above the form.
 *
 * The fox standing on the card is the "waiting" fox (a file is on its way).
 * It follows a file dragged over the page (Fox.tsx), and FILE_EGG is what it
 * does with the one you give it: a hop when the drop takes it, a puzzled
 * tilt when the drop or the server refuses it.
 */
export default function NewDocumentForm({ kind = "document" }: { kind?: "document" | "template" }) {
  const template = kind === "template";
  const [state, formAction, pending] = useActionState<UploadState, FormData>(upload, {});
  const [title, setTitle] = useState("");
  const [titleEdited, setTitleEdited] = useState(false);
  const [cheer, setCheer] = useState<{ n: number; with: FoxGesture }>({ n: 0, with: FILE_EGG.taken });
  // The server's refusal of a file stands until another file is chosen.
  const [fileErrorSeen, setFileErrorSeen] = useState<UploadState | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // Nothing is dropped on a phone: there the zone says what a tap does. Read
  // after mount, so the server's markup and the first render agree.
  const [touch, setTouch] = useState(false);
  useEffect(() => setTouch(matchMedia("(pointer: coarse)").matches), []);

  const nudge = (gesture: FoxGesture) => setCheer((c) => ({ n: c.n + 1, with: gesture }));
  useEffect(() => {
    if (state.field === "pdf") nudge(FILE_EGG.refused);
  }, [state]);

  const fileError = state.field === "pdf" && fileErrorSeen !== state ? state.error : undefined;
  const titleError = state.field === "title" && !title.trim() ? state.error : undefined;

  return (
    <div className={styles.stage}>
      <div className={styles.sheets}>
        <Fox moment="waiting" size={72} className={styles.fox} cheer={cheer.n || undefined} cheerWith={cheer.with} />
        <Card className={styles.card}>
          <form action={formAction}>
            <input type="hidden" name="kind" value={kind} />
            <CardBody className={styles.body}>
              {state.error && !state.field && (
                <Alert tone="danger" size="sm" live="assertive">
                  {state.error}
                </Alert>
              )}
              <FileDrop
                className={styles.drop}
                label={touch ? "Tap to choose a PDF" : "Drop your PDF here"}
                chooseLabel="Choose a PDF"
                name="pdf"
                accept="application/pdf,.pdf"
                maxSize={MAX_UPLOAD_BYTES}
                required
                uploading={pending}
                error={fileError}
                inputProps={{ ref: fileInput }}
                // The whole zone picks, not only its button: on a phone it is the thing you tap.
                onClick={(e) => {
                  if (!(e.target as Element).closest("button, input, a")) fileInput.current?.click();
                }}
                onFiles={([file]) => {
                  setFileErrorSeen(state);
                  nudge(FILE_EGG.taken);
                  if (file && !titleEdited) setTitle(nameFromFile(file.name));
                }}
                onReject={() => nudge(FILE_EGG.refused)}
              />
              <Field
                label={template ? "Template name" : "Document name"}
                hint={template ? "Each draft made from it starts with this name." : "What your signers will see in their invitation."}
                error={titleError}
                required
              >
                <Input
                  name="title"
                  type="text"
                  required
                  placeholder="Mutual NDA"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setTitleEdited(true);
                  }}
                />
              </Field>
            </CardBody>
            <CardFooter
              actions={
                <Button type="submit" variant="primary" loading={pending}>
                  Upload and open builder
                </Button>
              }
            >
              {template ? "Next you name the roles and place their fields." : "Next you place the fields and choose who signs."}
            </CardFooter>
          </form>
        </Card>
      </div>
    </div>
  );
}
