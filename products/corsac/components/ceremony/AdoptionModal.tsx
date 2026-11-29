"use client";

import { useEffect, useRef, useState } from "react";
import {
  ACCEPTED_IMAGE_TYPES,
  createSignaturePad,
  DEFAULT_SCRIPT_FONT,
  fontFamilyOf,
  ImageAdoptError,
  initialsOf,
  photoToInkPng,
  pointIn,
  rasterizeTypedSignature,
  type AdoptionMode,
  type ImageAdoptCode,
  type SignaturePad,
} from "@codefox/shared/signature/index.ts";
import { Checkbox, RadioCards } from "@/packages/brand/react/Choice";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { Tabs } from "@/packages/brand/react/Tabs";
import styles from "./ceremony.module.css";
import { SCRIPT_FONTS, type ScriptFontId } from "./fonts";

/**
 * Type/Draw signature adoption (spec §5). Type renders the name live in
 * the three OFL script fonts and rasterizes the chosen one to PNG; Draw is a
 * pointer-events canvas — mouse, touch, and stylus all deliver pointer events
 * — with midpoint-quadratic smoothing.
 *
 * Neither the pad nor the rasterizer lives here: both are
 * `@codefox/shared/signature`, so a mark adopted in Pampas Forms is the same
 * artefact as one adopted in a Corsac ceremony.
 */
interface Props {
  name: string;
  kind: "signature" | "initials";
  /** A mark of this kind the mailbox asked us to remember, offered only once the mailbox is proved. */
  saved?: boolean;
  /** Whether "remember this" may be offered at all (a proved mailbox only: `mailboxProof`). */
  canRemember?: boolean;
  onUseSaved?(): Promise<void>;
  /** Asks first; the dialog stays open either way. */
  onDeleteSaved?(): Promise<void>;
  /** Offered only over TLS; see handoffAvailable(). */
  onUsePhone?(): void;
  onAdopt(
    pngDataUrl: string,
    mode: AdoptionMode,
    typedName?: string,
    remember?: boolean,
  ): Promise<void>;
  onClose(): void;
}

const UPLOAD_ERROR: Record<ImageAdoptCode, string> = {
  "wrong-type": "That file is not an image. Use a PNG, JPEG, or WebP.",
  "too-large": "That image is over 25 MB. Try a smaller photo.",
  unreadable: "That image could not be opened. Try a different file.",
  "no-ink": "No signature found. Photograph a signature on plain paper, filling the frame.",
  "too-dark": "That photo is too dark to separate the ink. Try again in better light.",
  "too-detailed": "That image is too detailed to store. Crop it closer to the signature.",
};

export default function AdoptionModal({
  name,
  kind,
  saved = false,
  canRemember = false,
  onUseSaved,
  onDeleteSaved,
  onUsePhone,
  onAdopt,
  onClose,
}: Props) {
  const [tab, setTab] = useState<AdoptionMode>("type");
  const [uploadUrl, setUploadUrl] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [remember, setRemember] = useState(false);
  const [typedName, setTypedName] = useState(kind === "initials" ? initialsOf(name) : name);
  const [fontId, setFontId] = useState<ScriptFontId>(DEFAULT_SCRIPT_FONT);
  const [busy, setBusy] = useState(false);
  const [hasInk, setHasInk] = useState(false);
  const previewRefs = useRef(new Map<string, HTMLSpanElement>());
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const padRef = useRef<SignaturePad | null>(null);

  // The pad sizes its own backing store, so it is built once the canvas is
  // actually in the layout — i.e. each time the Draw tab is opened.
  useEffect(() => {
    if (tab !== "draw") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pad = createSignaturePad(canvas);
    padRef.current = pad;
    setHasInk(false);
    return () => {
      pad.destroy();
      padRef.current = null;
    };
  }, [tab]);

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    padRef.current?.begin(pointIn(e.currentTarget, e));
    setHasInk(true);
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    padRef.current?.extend(pointIn(e.currentTarget, e));
  }

  function onPointerUp() {
    padRef.current?.end();
  }

  function clearCanvas() {
    padRef.current?.clear();
    setHasInk(false);
  }

  const canAdopt =
    tab === "type" ? typedName.trim().length > 0 : tab === "upload" ? !!uploadUrl : hasInk;

  async function takeFile(file: File | undefined | null): Promise<void> {
    if (!file) return;
    setReading(true);
    setUploadError(null);
    try {
      setUploadUrl(await photoToInkPng(file));
    } catch (e) {
      setUploadUrl(null);
      setUploadError(
        e instanceof ImageAdoptError
          ? UPLOAD_ERROR[e.code]
          : "That image could not be read. Try a different file.",
      );
    } finally {
      setReading(false);
    }
  }

  async function adopt() {
    setBusy(true);
    try {
      if (tab === "type") {
        const previewEl = previewRefs.current.get(fontId);
        if (!previewEl) return;
        const dataUrl = await rasterizeTypedSignature(
          typedName.trim(),
          fontFamilyOf(previewEl),
        );
        await onAdopt(dataUrl, "type", typedName.trim(), remember);
      } else if (tab === "upload") {
        // Already inked, trimmed, and size-checked when the file was picked —
        // this is the same PNG the preview above is showing.
        if (!uploadUrl) return;
        await onAdopt(uploadUrl, "upload", undefined, remember);
      } else {
        // The pad exports ink-trimmed and edge-capped: the stored PNG is the
        // signature, not the whole canvas — otherwise every aspect-fit
        // consumer (the overlay, the certificate, the sealer) scales the empty
        // margins and the ink renders as a speck.
        const dataUrl = padRef.current?.toPngDataUrl();
        if (!dataUrl) return;
        await onAdopt(dataUrl, "draw", undefined, remember);
      }
    } finally {
      setBusy(false);
    }
  }

  const noun = kind === "initials" ? "initials" : "signature";
  return (
    <Dialog open onClose={onClose}>
      <DialogContent>
        <DialogTitle>Adopt your {noun}</DialogTitle>

        <div className={styles.dialogFields}>
          {saved && onUseSaved && (
            <Alert
              tone="plain"
              size="sm"
              live="off"
              role="note"
              icon={<Icon name="signature" />}
              action={
                <>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={busy}
                    onClick={() => {
                      setBusy(true);
                      void onUseSaved().finally(() => setBusy(false));
                    }}
                  >
                    {kind === "initials" ? "Use them" : "Use it"}
                  </Button>
                  {onDeleteSaved && (
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => void onDeleteSaved()}>
                      Delete
                    </Button>
                  )}
                </>
              }
            >
              {kind === "initials" ? "You have saved initials." : "You have a saved signature."}
            </Alert>
          )}

          <Tabs
            label={`How to make your ${noun}`}
            value={tab}
            onValueChange={(v) => setTab(v as AdoptionMode)}
            items={[
              { value: "type", label: "Type" },
              { value: "draw", label: "Draw" },
              { value: "upload", label: "Upload" },
            ]}
          />

          {tab === "type" ? (
            <>
              <Field label={`Your ${noun}`}>
                <Input size="touch" value={typedName} onValueChange={setTypedName} />
              </Field>
              <RadioCards
                legend="Style"
                value={fontId}
                onValueChange={(v) => setFontId(v as ScriptFontId)}
                options={SCRIPT_FONTS.map((font) => ({
                  value: font.id,
                  description: font.label,
                  label: (
                    <span
                      ref={(el) => {
                        if (el) previewRefs.current.set(font.id, el);
                        else previewRefs.current.delete(font.id);
                      }}
                      className={`${styles.fontPreview} ${font.className}`}
                    >
                      {typedName.trim() || "Your name"}
                    </span>
                  ),
                }))}
              />
            </>
          ) : tab === "upload" ? (
            <>
              <FileDrop
                accept={ACCEPTED_IMAGE_TYPES.join(",")}
                label="Drop or choose a photo of your signature"
                chooseLabel="Choose a photo"
                uploading={reading}
                error={uploadError ?? undefined}
                onFiles={(files) => void takeFile(files[0])}
              />
              {/* The processed ink on the panel, so what you see here is exactly
                  the transparent PNG that gets stored. */}
              {uploadUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={uploadUrl} alt="Your uploaded signature" className={styles.uploadPreview} />
              )}
              {!uploadError && (
                <p className={styles.hint}>
                  Sign on plain paper and photograph it straight on. The paper is removed for you.
                </p>
              )}
            </>
          ) : (
            <div>
              <canvas
                ref={canvasRef}
                className={styles.drawCanvas}
                aria-label={`Draw your ${noun} here`}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
              />
              <p className={styles.hint}>Draw with your finger, stylus, or mouse.</p>
            </div>
          )}

          {/* Offered only once the mailbox is proved, for a mark made any of the three ways. */}
          {canRemember && (tab !== "upload" || !!uploadUrl) && (
            <Checkbox
              checked={remember}
              onCheckedChange={setRemember}
              label={
                kind === "initials"
                  ? `Remember these initials and offer them on future documents sent to ${name ? "you" : "this address"}. You can delete them at any time.`
                  : `Remember this signature and offer it on future documents sent to ${name ? "you" : "this address"}. You can delete it at any time.`
              }
            />
          )}

          {onUsePhone && (
            <Button
              variant="ghost"
              size="sm"
              className={styles.phoneButton}
              leading={<Icon name="smartphone" />}
              onClick={onUsePhone}
              disabled={busy}
            >
              Sign on my phone instead
            </Button>
          )}
        </div>

        <DialogFooter>
          {tab === "draw" && (
            <Button
              size="touch"
              className={styles.footStart}
              disabled={busy || !hasInk}
              onClick={clearCanvas}
            >
              Clear
            </Button>
          )}
          <Button size="touch" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size="touch" loading={busy} disabled={!canAdopt} onClick={adopt}>
            Adopt
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
