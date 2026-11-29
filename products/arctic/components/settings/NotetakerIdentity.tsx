"use client";
import { useEffect, useRef, useState } from "react";
import { ImageUp } from "lucide-react";
import { Button, Field, Input } from "@brand/react/controls";
import { SkeletonCard } from "@brand/react/Skeleton";
import { SettingsGroup } from "@brand/react/Frame";
import { withBasePath } from "@codefox/shared/http/base-path";
import { toastError } from "@brand/react/Toaster";

/**
 * The org's notetaker identity, editable in place: the name every participant
 * reads in the attendee list, and the picture the bot's camera tile shows.
 *
 * Both are ORG-level, not personal — they are what a customer on the other
 * side of a call sees — so a member sees the same card read-only and only an
 * admin gets the controls. The server decides that (`canEdit`), not this
 * component; the disabled state here is an affordance, never the check.
 */

export interface NotetakerIdentity {
  botName: string;
  botImage: string | null;
  custom: { botName: boolean; botImage: boolean };
  defaultBotName: string;
  canEdit: boolean;
  limits: { nameMax: number; imageMaxBytes: number; imageTypes: string[] };
}

/** File → data: URL, the shape the API stores and the bot renders. */
function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read that file"));
    reader.readAsDataURL(file);
  });
}

export function NotetakerIdentityPanel({
  onChange,
}: {
  /** Told the new name after a successful save, so sibling copy can follow it. */
  onChange?: (identity: NotetakerIdentity) => void;
}) {
  const [identity, setIdentity] = useState<NotetakerIdentity | null>(null);
  const [name, setName] = useState("");
  const [image, setImage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const apply = (next: NotetakerIdentity) => {
    setIdentity(next);
    // The field shows the org's OWN name, empty when it has never set one — so
    // the placeholder can carry the default instead of the field pretending the
    // default was typed by someone.
    setName(next.custom.botName ? next.botName : "");
    setImage(next.botImage);
    onChange?.(next);
  };

  useEffect(() => {
    let live = true;
    fetch("/api/settings/notetaker", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: NotetakerIdentity | null) => {
        if (live && d) apply(d);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!identity) {
    return <SkeletonCard lines={2} />;
  }

  const { canEdit, limits } = identity;
  const dirty =
    name.trim() !== (identity.custom.botName ? identity.botName : "") ||
    image !== identity.botImage;

  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch("/api/settings/notetaker", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // Empty string is a real request here — "put the name back to the
        // install default" — which is why both fields are always sent.
        body: JSON.stringify({ botName: name.trim() || null, botImage: image }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error || "Could not save the notetaker.");
        toastError("Could not save the notetaker", body.error || res.statusText);
        return;
      }
      apply({ ...identity, ...body });
      setSaved(true);
    } catch (e) {
      setError("Could not reach the server.");
      toastError("Could not save the notetaker", e);
    } finally {
      setBusy(false);
    }
  };

  const pickImage = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setSaved(false);
    if (!limits.imageTypes.includes(file.type)) {
      setError(`Use a ${limits.imageTypes.map((t) => t.replace("image/", "")).join(", ")} image.`);
      return;
    }
    // Checked here as well as on the server: a 4 MB upload rejected after the
    // round trip is a worse answer than the same rejection instantly.
    if (file.size > limits.imageMaxBytes) {
      setError(`That image is over ${Math.round(limits.imageMaxBytes / 1024)} KB.`);
      return;
    }
    try {
      setImage(await readAsDataUrl(file));
    } catch {
      setError("Could not read that file.");
    }
  };

  return (
    <SettingsGroup
      title="The notetaker"
      description="What joins your calls. Participants see this name in the attendee list and this picture on the bot's camera tile, so they know who is recording."
      className="mb-8 last:mb-0"
    >
      <div className="flex flex-col gap-4 px-4 py-4 sm:flex-row sm:items-start">
        <div className="flex items-center gap-3">
          {/* The tile art is arbitrary uploaded bytes, so it renders through
              a plain <img>: next/image would proxy and cache it, and a data:
              URL is already local. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={image || withBasePath("/brand/arctic.svg")}
            alt=""
            className="h-14 w-14 shrink-0 rounded-lg border border-border bg-surface-2 object-cover"
          />
          {canEdit && (
            <div className="flex flex-col gap-1.5">
              <input
                ref={fileInput}
                type="file"
                accept={limits.imageTypes.join(",")}
                className="sr-only"
                onChange={(e) => {
                  void pickImage(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <Button
                size="sm"
                onClick={() => fileInput.current?.click()}
                disabled={busy}
              >
                <ImageUp className="h-4 w-4" aria-hidden="true" />
                {image ? "Replace picture" : "Upload picture"}
              </Button>
              {image && (
                <Button size="sm" variant="ghost" onClick={() => setImage(null)} disabled={busy}>
                  Use the default
                </Button>
              )}
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <Field
            label="Display name in calls"
            hint={
              canEdit
                ? `Leave it empty to use ${identity.defaultBotName}. On Google Meet the bot joins signed in, so the roster shows its Google account name. The name here is what Teams and Zoom display, and what the camera tile says on every platform.`
                : "Only a manager can change what the notetaker is called."
            }
          >
            <Input
              id="bot-name"
            type="text"
            value={canEdit ? name : identity.botName}
            readOnly={!canEdit}
            maxLength={limits.nameMax}
            placeholder={identity.defaultBotName}
            onChange={(e) => {
              setName(e.target.value);
              setSaved(false);
            }}
            className="read-only:text-muted"
            />
          </Field>

          {canEdit && (
            <div className="mt-3 flex items-center gap-3">
              <Button size="sm" variant="primary" onClick={save} disabled={!dirty} loading={busy}>
                Save
              </Button>
              <span aria-live="polite" className="text-xs text-muted">
                {error ? <span className="text-danger">{error}</span> : saved ? "Saved." : null}
              </span>
            </div>
          )}
        </div>
      </div>
    </SettingsGroup>
  );
}
