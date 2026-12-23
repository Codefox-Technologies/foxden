"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ImageUp } from "lucide-react";
import { Button, Field, Input, Label, Select } from "@brand/react/controls";
import { SkeletonCard } from "@brand/react/Skeleton";
import { SettingsGroup } from "@brand/react/Frame";
import { toastError } from "@brand/react/Toaster";

/**
 * With Codefox Admin connected the name and logo are set there, so this card shows only on an Arctic running
 * alone, or where Arctic has a look of its own to change or reset.
 */

type BylineMode = "default" | "custom" | "none";

interface Branding {
  productName: string;
  markImage: string | null;
  byline: string;
  bylineMode: BylineMode;
  custom: { productName: boolean; markImage: boolean; byline: boolean };
  defaults: { productName: string; byline: string; mark: string; markFromCompany: boolean };
  canEdit: boolean;
  /** Null when this workspace is not the one Admin names. */
  companyAdminUrl: string | null;
  limits: { nameMax: number; bylineMax: number; imageMaxBytes: number; imageTypes: string[] };
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read that file"));
    reader.readAsDataURL(file);
  });
}

export function BrandingPanel() {
  const router = useRouter();
  const [saved, setSaved] = useState<Branding | null>(null);
  const [name, setName] = useState("");
  const [mark, setMark] = useState<string | null>(null);
  const [bylineMode, setBylineMode] = useState<BylineMode>("default");
  const [byline, setByline] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const apply = (next: Branding) => {
    setSaved(next);
    // The org's own values, empty when never set, so the placeholder shows the default.
    setName(next.custom.productName ? next.productName : "");
    setMark(next.markImage);
    setBylineMode(next.bylineMode);
    setByline(next.bylineMode === "custom" ? next.byline : "");
  };

  useEffect(() => {
    let live = true;
    fetch("/api/settings/branding", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Branding | null) => {
        if (live && d) apply(d);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  if (!saved) {
    return <SkeletonCard lines={3} />;
  }

  const { canEdit, limits, defaults } = saved;
  if (saved.companyAdminUrl && !Object.values(saved.custom).some(Boolean)) return null;
  const bylineValue = bylineMode === "default" ? null : bylineMode === "none" ? "none" : byline.trim();
  const savedByline =
    saved.bylineMode === "default" ? null : saved.bylineMode === "none" ? "none" : saved.byline;
  const dirty =
    name.trim() !== (saved.custom.productName ? saved.productName : "") ||
    mark !== saved.markImage ||
    bylineValue !== savedByline;

  const save = async () => {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const res = await fetch("/api/settings/branding", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // All three always sent: an empty field means "back to the default", not an omission.
        body: JSON.stringify({
          productName: name.trim() || null,
          markImage: mark,
          byline: bylineValue,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error || "Could not save the branding.");
        toastError("Could not save the branding", body.error || res.statusText);
        return;
      }
      apply({ ...saved, ...body });
      setDone(true);
      // The identity is resolved in the server layout, so only a refresh updates the page around this form.
      router.refresh();
    } catch (e) {
      setError("Could not reach the server.");
      toastError("Could not save the branding", e);
    } finally {
      setBusy(false);
    }
  };

  const pickImage = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setDone(false);
    if (!limits.imageTypes.includes(file.type)) {
      setError(`Use a ${limits.imageTypes.map((t) => t.replace("image/", "")).join(", ")} image.`);
      return;
    }
    // Here as well as on the server, so the answer is instant.
    if (file.size > limits.imageMaxBytes) {
      setError(`That image is over ${Math.round(limits.imageMaxBytes / 1024)} KB.`);
      return;
    }
    try {
      setMark(await readAsDataUrl(file));
    } catch {
      setError("Could not read that file.");
    }
  };

  return (
    <SettingsGroup
      title="Branding"
      description="Your organization's name and logo, wherever this workspace shows its own identity: the sidebar, the browser tab and the header of every meeting you share by email."
      className="mb-8 last:mb-0"
    >
      <div className="flex flex-col gap-5 px-4 py-4">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="flex items-center gap-3">
            {/* A plain <img>: next/image would proxy and cache the uploaded bytes, and a data: URL is already local. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={mark || defaults.mark}
              alt=""
              className="h-14 w-14 shrink-0 rounded-lg border border-border bg-surface-2 object-contain p-1.5"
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
                  {mark ? "Replace logo" : "Upload logo"}
                </Button>
                {mark && (
                  <Button size="sm" variant="ghost" onClick={() => setMark(null)} disabled={busy}>
                    {defaults.markFromCompany ? "Use the company's logo" : "Use the default"}
                  </Button>
                )}
              </div>
            )}
          </div>

          <Field
            className="min-w-0 flex-1"
            label="Workspace name"
            hint={
              canEdit
                ? `Leave it empty to stay ${defaults.productName}. A square logo reads best. It also becomes the browser tab's icon.`
                : "Only a manager can change the workspace name."
            }
          >
            <Input
              id="workspace-name"
              type="text"
              value={canEdit ? name : saved.productName}
              readOnly={!canEdit}
              maxLength={limits.nameMax}
              placeholder={defaults.productName}
              onChange={(e) => {
                setName(e.target.value);
                setDone(false);
              }}
              className="read-only:text-muted"
            />
          </Field>
        </div>

        {defaults.markFromCompany && (
          <p className="fx-hint">
            {mark
              ? "This logo replaces the company's in Arctic. The company's logo is set in Codefox Admin, once for every product."
              : `This is the company's logo, set in Codefox Admin, once for every product.${canEdit ? " Upload one here to use a different logo in Arctic." : ""}`}
            {saved.companyAdminUrl && (
              <>
                {" "}
                <a
                  href={saved.companyAdminUrl}
                  className="text-primary underline-offset-2 hover:underline"
                  target="_blank"
                  rel="noreferrer"
                >
                  Open Codefox Admin
                </a>
              </>
            )}
          </p>
        )}

        <div className="min-w-0">
          <Label htmlFor="workspace-byline">Attribution</Label>
          <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
            <Select
              id="workspace-byline"
              value={bylineMode}
              disabled={!canEdit || busy}
              onChange={(e) => {
                setBylineMode(e.target.value as BylineMode);
                setDone(false);
              }}
              className="sm:w-56"
            >
              <option value="default">{defaults.byline || "The install's default"}</option>
              <option value="custom">Your own line</option>
              <option value="none">Don&apos;t show one</option>
            </Select>
            {bylineMode === "custom" && (
              <Input
                type="text"
                value={byline}
                readOnly={!canEdit}
                maxLength={limits.bylineMax}
                placeholder="by Your Company"
                aria-label="Attribution line"
                onChange={(e) => {
                  setByline(e.target.value);
                  setDone(false);
                }}
                className="read-only:text-muted"
              />
            )}
          </div>
          <p className="fx-hint mt-1.5">
            The small line under the wordmark, and in the footer of shared meetings.
          </p>
        </div>

        {canEdit && (
          <div className="flex items-center gap-3">
            <Button size="sm" variant="primary" onClick={save} disabled={!dirty} loading={busy}>
              Save
            </Button>
            <span aria-live="polite" className="text-xs text-muted">
              {error ? <span className="text-danger">{error}</span> : done ? "Saved." : null}
            </span>
          </div>
        )}
      </div>
    </SettingsGroup>
  );
}
