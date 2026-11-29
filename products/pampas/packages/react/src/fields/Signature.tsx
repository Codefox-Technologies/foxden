"use client";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ApiError, type Strings } from "@codefoxai/pampas-core";
import {
  ACCEPTED_IMAGE_TYPES,
  createSignaturePad,
  dataUrlToFile,
  DEFAULT_SCRIPT_FONT,
  fontFamilyOf,
  ImageAdoptError,
  photoToInkPng,
  pointIn,
  rasterizeTypedSignature,
  SCRIPT_FONTS,
  type AdoptionMode,
  type ScriptFontId,
  type SignaturePad,
  // The signature stack is Corsac Sign's, reached through the committed
  // packages/shared symlink — a relative path because this package may import
  // nothing but react and pampas-core by name.
} from "../../../shared/src/signature/index.ts";
import { useHandoff, useUpload } from "../context";
import type { FieldProps } from "./types";

// too_many gets its own copy: the shared string ("Choose fewer options.") is
// multi-select language, and on a signature pad the code means a signature is
// already mid-save on this field.
const mapError = (e: unknown, s: Strings) =>
  e instanceof ApiError ? (e.code === "too_many" ? s.signatureTooMany : s.errors[e.code] ?? s.uploadFailed) : s.uploadFailed;

/** §5's committed shape: the uploaded PNG's fileId plus the moment Done was pressed. */
const isSigned = (v: unknown): boolean =>
  typeof v === "object" && v !== null && !Array.isArray(v) && typeof (v as { fileId?: unknown }).fileId === "string";

// Three ways to adopt a mark, all of them Corsac Sign's (@codefox/shared/signature):
// Draw is a pointer canvas with midpoint-quadratic smoothing, Type sets the name in
// one of three script faces, Upload lifts the ink off a photo of paper in the browser.
// Each produces the same artefact — a trimmed transparent PNG — which Done pushes
// through the SAME UploadHandle pipeline file_upload uses, committing
// { fileId, signedAt, mode }. In preview (null handle) every tab still works but Done
// stays disabled: nothing can be saved.
export default function SignatureField({ field, value, onChange, error, strings, id }: FieldProps) {
  const handle = useUpload(); // null = preview: the pad draws, Done stays disabled (§6)
  const handoff = useHandoff(); // null = no draft to hand off from, or no TLS: no phone link
  const [phone, setPhone] = useState<PhoneState | null>(null);
  // The mark that was last committed, as this session saw it. The stored file has no
  // respondent-readable URL, so a reload shows nothing here — but within a session the
  // signer sees exactly what they signed with, whichever tab (or phone) produced it.
  const [signedPreview, setSignedPreview] = useState<string | null>(null);
  const [tab, setTab] = useState<AdoptionMode>("draw");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const padRef = useRef<SignaturePad | null>(null);
  const previewRefs = useRef(new Map<string, HTMLSpanElement>());
  const [hasInk, setHasInk] = useState(false);
  const [typedName, setTypedName] = useState("");
  const [fontId, setFontId] = useState<ScriptFontId>(DEFAULT_SCRIPT_FONT);
  const [uploadUrl, setUploadUrl] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // The pad sizes its own backing store from the canvas's CSS box, so it is
  // built once the canvas is in the layout — i.e. each time Draw is opened.
  // jsdom (no layout, no real 2d context) exercises its guards: a zero rect
  // falls back to the pad's default box, a null context makes drawing a no-op.
  useEffect(() => {
    if (tab !== "draw") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pad = createSignaturePad(canvas);
    padRef.current = pad;
    setHasInk(false);
    return () => { pad.destroy(); padRef.current = null; };
  }, [tab]);

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (busy) return;
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* jsdom / inactive pointer */ }
    padRef.current?.begin(pointIn(e.currentTarget, e));
    setHasInk(true);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    padRef.current?.extend(pointIn(e.currentTarget, e));
  };
  const endStroke = () => padRef.current?.end();

  async function takeFile(file: File | undefined | null): Promise<void> {
    if (!file) return;
    setReading(true);
    setUploadError(null);
    try {
      setUploadUrl(await photoToInkPng(file));
    } catch (e) {
      setUploadUrl(null);
      setUploadError(e instanceof ImageAdoptError
        ? strings.signatureUploadErrors[e.code] ?? strings.uploadFailed
        : strings.uploadFailed);
    } finally {
      setReading(false);
    }
  }

  const ready = tab === "draw" ? hasInk : tab === "type" ? typedName.trim().length > 0 : !!uploadUrl;

  const clear = () => {
    if (tab === "draw") { padRef.current?.clear(); setHasInk(false); }
    if (tab === "type") setTypedName("");
    if (tab === "upload") setUploadUrl(null);
    setUploadError(null);
    setSignedPreview(null);
    if (isSigned(value)) onChange(null); // a cleared pad withdraws the committed §5 value
  };

  /** The trimmed transparent PNG this tab is currently showing, or null. */
  async function currentPng(): Promise<string | null> {
    if (tab === "draw") return padRef.current?.toPngDataUrl() ?? null;
    if (tab === "upload") return uploadUrl;
    const preview = previewRefs.current.get(fontId);
    if (!preview) return null;
    return rasterizeTypedSignature(typedName.trim(), fontFamilyOf(preview));
  }

  /** Push one PNG through the upload pipeline and commit the §5 value. */
  const commit = (dataUrl: string, mode: AdoptionMode) => {
    const h = handle;
    if (!h) return Promise.resolve();
    const file = dataUrlToFile(dataUrl, "signature.png");
    return h.upload(field.id, file, () => {}).then(
      (r) => {
        setBusy(false);
        setSignedPreview(dataUrl);
        onChange({
          fileId: r.fileId,
          signedAt: new Date().toISOString(),
          mode,
          ...(mode === "type" ? { typedName: typedName.trim() } : {}),
        });
      },
      (e: unknown) => { setBusy(false); setUploadError(mapError(e, strings)); },
    );
  };

  const done = () => {
    if (!handle || busy || !ready) return;
    setBusy(true);
    setUploadError(null);
    void currentPng().then(
      (dataUrl) => {
        if (!dataUrl) { setBusy(false); setUploadError(strings.uploadFailed); return; }
        return commit(dataUrl, tab);
      },
      () => { setBusy(false); setUploadError(strings.uploadFailed); },
    );
  };

  // "Sign on my phone": mint a code, show it, poll until the phone delivers, then put
  // the proposal in front of the human here — the one participant who authenticated
  // anything. Accepting uploads the bytes through the SAME pipeline Done uses, so the
  // phone never writes a file; it only ever proposes one.
  const startPhone = () => {
    if (!handoff || busy) return;
    setUploadError(null);
    setPhone({ kind: "minting" });
    handoff.mint(field.id).then(
      (m) => setPhone({ kind: "waiting", id: m.id, qrSvg: m.qrSvg }),
      (e: unknown) => {
        setPhone(null);
        setUploadError(e instanceof ApiError && e.code === "handoff_unavailable" ? strings.signaturePhoneUnavailable : strings.signaturePhoneFailed);
      },
    );
  };
  useEffect(() => {
    if (!handoff || phone?.kind !== "waiting") return;
    const { id } = phone;
    let live = true;
    const timer = setInterval(() => {
      handoff.status(id).then(
        (s) => {
          if (!live) return;
          if (s.state === "captured" && s.pngBase64) setPhone({ kind: "captured", id, dataUrl: `data:image/png;base64,${s.pngBase64}` });
          else if (s.state !== "pending") { setPhone(null); setUploadError(strings.signaturePhoneFailed); }
        },
        () => { /* a dropped poll is not an error worth showing; the next one retries */ },
      );
    }, 3000);
    return () => { live = false; clearInterval(timer); };
  }, [handoff, phone, strings.signaturePhoneFailed]);
  const decidePhone = (decision: "accept" | "discard") => {
    if (!handoff || phone?.kind !== "captured") return;
    const { id, dataUrl } = phone;
    setBusy(true);
    handoff.decide(id, decision).then(
      () => {
        setPhone(null);
        if (decision === "discard") { setBusy(false); return; }
        return commit(dataUrl, "draw");
      },
      () => { setBusy(false); setPhone(null); setUploadError(strings.signaturePhoneFailed); },
    );
  };

  const tabs: Array<[AdoptionMode, string]> = [
    ["draw", strings.signatureTabDraw],
    ["type", strings.signatureTabType],
    ["upload", strings.signatureTabUpload],
  ];

  return (
    <div className="pf-signature">
      <div className="pf-signature-tabs" role="tablist" aria-label={strings.signatureModeLabel}>
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={`pf-signature-tab${tab === key ? " pf-signature-tab--active" : ""}`}
            onClick={() => { setTab(key); setUploadError(null); }}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "draw" ? (
        <canvas
          ref={canvasRef}
          id={id}
          className="pf-signature-canvas"
          tabIndex={0}
          aria-label={strings.signatureDraw}
          aria-invalid={!!error || undefined}
          aria-describedby={error ? `${id}-error` : `${id}-hint`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endStroke}
          onPointerLeave={endStroke}
          onPointerCancel={endStroke}
        />
      ) : tab === "type" ? (
        <div className="pf-signature-type">
          <label className="pf-label" htmlFor={`${id}-typed`}>{strings.signatureTypeLabel}</label>
          <input
            id={`${id}-typed`}
            className="pf-input"
            value={typedName}
            autoComplete="name"
            onChange={(e) => setTypedName(e.target.value)}
          />
          <div role="radiogroup" aria-label={strings.signatureFontLabel} className="pf-signature-fonts">
            {SCRIPT_FONTS.map((font) => (
              <label
                key={font.id}
                className={`pf-signature-font${fontId === font.id ? " pf-signature-font--active" : ""}`}
              >
                <input
                  type="radio"
                  name={`${id}-font`}
                  checked={fontId === font.id}
                  aria-label={font.label}
                  onChange={() => setFontId(font.id)}
                />
                <span
                  ref={(el) => {
                    if (el) previewRefs.current.set(font.id, el);
                    else previewRefs.current.delete(font.id);
                  }}
                  className="pf-signature-font-preview"
                  // The host page may self-host the real face and point the
                  // variable at it; the stack behind it is what everyone else
                  // renders in. The rasterizer reads back whichever resolved.
                  style={{ fontFamily: `var(--pf-script-${font.id}, ${font.fallbackStack})` }}
                >
                  {typedName.trim() || strings.signatureTypePlaceholder}
                </span>
              </label>
            ))}
          </div>
        </div>
      ) : (
        <div className="pf-signature-upload">
          <input
            id={`${id}-photo`}
            type="file"
            className="pf-signature-file"
            accept={ACCEPTED_IMAGE_TYPES.join(",")}
            onChange={(e) => void takeFile(e.target.files?.[0])}
          />
          <label
            htmlFor={`${id}-photo`}
            className="pf-signature-well"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); void takeFile(e.dataTransfer.files?.[0]); }}
          >
            {reading
              ? <span>{strings.signatureUploadReading}</span>
              : uploadUrl
                ? <img src={uploadUrl} alt={strings.signatureUploadPreviewAlt} className="pf-signature-well-preview" />
                : (
                  <>
                    <span>{strings.signatureUploadPrompt}</span>
                    <span className="pf-hint">{strings.signatureUploadBrowse}</span>
                  </>
                )}
          </label>
          <p className="pf-hint">{strings.signatureUploadHint}</p>
        </div>
      )}

      {signedPreview && isSigned(value) && (
        <figure className="pf-signature-signed">
          <img src={signedPreview} alt={strings.signatureSignedAlt} />
          <figcaption className="pf-hint">{strings.signatureSigned}</figcaption>
        </figure>
      )}
      {handoff && (
        <button type="button" className="pf-signature-phone-link" onClick={startPhone} disabled={busy || phone !== null}>
          {strings.signaturePhoneLink}
        </button>
      )}
      {phone && (
        <PhoneDialog
          state={phone}
          strings={strings}
          busy={busy}
          onCancel={() => setPhone(null)}
          onDecide={decidePhone}
        />
      )}
      {/* §5's sentence is the pad's default hint — the FieldShell renders the field's own hint when one exists */}
      {!field.hint && <p className="pf-hint" id={`${id}-hint`}>{strings.signatureHint}</p>}
      {!handle && <p className="pf-hint pf-signature-preview">{strings.signaturePreview}</p>}
      <div className="pf-signature-controls">
        <button type="button" className="pf-button pf-button--secondary" onClick={clear}>{strings.signatureClear}</button>
        <button type="button" className="pf-button" onClick={done} disabled={!handle || busy || !ready}>{strings.signatureDone}</button>
      </div>
      {uploadError && <p className="pf-error" role="alert">{uploadError}</p>}
    </div>
  );
}

type PhoneState =
  | { kind: "minting" }
  | { kind: "waiting"; id: string; qrSvg: string }
  | { kind: "captured"; id: string; dataUrl: string };

// The desktop half of "sign on your phone" — Corsac's PhoneHandoff, in the widget's
// own classes. A dialog in its own right, over a scrim, so it can never fall into
// document flow underneath the field it was opened from.
function PhoneDialog({ state, strings, busy, onCancel, onDecide }: {
  state: PhoneState; strings: Strings; busy: boolean; onCancel: () => void; onDecide: (d: "accept" | "discard") => void;
}) {
  const captured = state.kind === "captured";
  return (
    <div className="pf-signature-scrim" role="dialog" aria-modal="true" aria-label={captured ? strings.signaturePhoneArrivedTitle : strings.signaturePhoneTitle}>
      <div className="pf-signature-dialog">
        {captured ? (
          <>
            <h3 className="pf-signature-dialog-title">{strings.signaturePhoneArrivedTitle}</h3>
            <img src={state.dataUrl} alt={strings.signaturePhonePreviewAlt} className="pf-signature-well-preview" />
            {/* The human gate. Everything before this point is a proposal from a device that authenticated nothing. */}
            <p className="pf-hint">{strings.signaturePhoneArrivedNote}</p>
            <div className="pf-signature-controls">
              <button type="button" className="pf-button pf-button--secondary" disabled={busy} onClick={() => onDecide("discard")}>{strings.signaturePhoneDiscard}</button>
              <button type="button" className="pf-button" disabled={busy} onClick={() => onDecide("accept")}>{strings.signaturePhoneUse}</button>
            </div>
          </>
        ) : (
          <>
            <h3 className="pf-signature-dialog-title">{strings.signaturePhoneTitle}</h3>
            {state.kind === "waiting"
              // Our own generated SVG — @codefox/shared/qr — never user input.
              ? <div className="pf-signature-qr" dangerouslySetInnerHTML={{ __html: state.qrSvg }} />
              : <div className="pf-signature-qr" aria-hidden="true" />}
            <p className="pf-hint">{strings.signaturePhoneNote}</p>
            <button type="button" className="pf-button pf-button--secondary" onClick={onCancel}>{strings.signaturePhoneCancel}</button>
          </>
        )}
      </div>
    </div>
  );
}
