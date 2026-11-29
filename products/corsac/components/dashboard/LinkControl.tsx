"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { LINK_SHARING_COPY } from "@codefox/shared/access";
import {
  createDocumentLinkAction,
  revokeDocumentLinkAction,
  setDocumentLinkExpiryAction,
} from "@/app/(dashboard)/documents/actions";
import type { DocumentLink } from "@/lib/documents/links";
import styles from "@/components/dashboard/dashboard.module.css";
import { attempt } from "@/lib/attempt";
import { CopyButton } from "@/packages/brand/react/copy";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Input } from "@/packages/brand/react/inputs";
import { SearchSelect } from "@/packages/brand/react/SearchSelect";
import { toast } from "@/packages/brand/react/Toaster";
import { withBasePath } from "@codefox/shared/http/base-path.ts";
import { formatDateTime } from "@codefox/shared/format";

/**
 * "Anyone with the link can view" for one document (0019).
 *
 * A link is a READER capability, orthogonal to the ladder and to per-person
 * shares — its own card. It is off until an owner creates one; once live it can
 * be copied, given an expiry, reset (rotated, killing the old URL), or revoked.
 *
 * The URL is built client-side from the current origin so this component needs
 * no server env. State is seeded from the server and updated from each action's
 * return, so the panel reflects the real token without a full refresh.
 */
const DAY_MS = 86_400_000;
// `value` is the select's option value; "never" is a distinct sentinel so it
// never collides with the placeholder's empty value (which means "no change").
const EXPIRY_PRESETS: { label: string; value: string; days: number | null }[] = [
  { label: LINK_SHARING_COPY.noExpiry, value: "never", days: null },
  { label: "7 days", value: "7", days: 7 },
  { label: "30 days", value: "30", days: 30 },
];

export default function LinkControl({
  docId,
  link: initial,
}: {
  docId: string;
  link: DocumentLink | null;
}) {
  const [link, setLink] = useState<DocumentLink | null>(initial);
  const [origin, setOrigin] = useState("");
  const [pending, startTransition] = useTransition();
  const confirm = useConfirm();
  const expiryLabelId = useId();

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const url = link ? `${origin}${withBasePath(`/l/${link.token}`)}` : "";

  /** A refusal or a failed request answers with an error toast titled `failed`. */
  function run(failed: string, fn: () => Promise<{ error?: string }>, onOk?: () => void) {
    startTransition(async () => {
      const result = await attempt(failed, fn);
      if (!result.error) onOk?.();
    });
  }

  function create() {
    run(
      "Could not turn link sharing on",
      async () => {
        const r = await createDocumentLinkAction(docId, null);
        if (r.link) setLink(r.link);
        return r;
      },
      () => toast("Link sharing is on. Anyone with the link can view the document.", { tone: "success" }),
    );
  }

  // Revoking cannot be undone: a new link is a new address. The confirm says
  // so and names who loses it (canon 10, den gate G1).
  async function revoke() {
    const yes = await confirm({
      title: "Turn off the link?",
      message: "Anyone who has it can no longer open the document. If you turn the link on again, it is a new address.",
      confirmLabel: LINK_SHARING_COPY.revoke,
    });
    if (yes)
      run(
        "Could not turn the link off",
        async () => revokeDocumentLinkAction(docId),
        () => {
          setLink(null);
          toast("Link turned off. It no longer opens the document.");
        },
      );
  }

  function changeExpiry(days: number | null) {
    const iso = days == null ? null : new Date(Date.now() + days * DAY_MS).toISOString();
    run(
      "Could not change when the link expires",
      async () => setDocumentLinkExpiryAction(docId, iso),
      () => {
        setLink((prev) => (prev ? { ...prev, expiresAt: iso ? Date.parse(iso) : null } : prev));
        toast(days == null ? "The link no longer expires" : `The link now expires in ${days} days`, { tone: "success" });
      },
    );
  }

  if (!link) {
    return (
      <div className={styles.inlineControl}>
        <p className="fx-form-hint">{LINK_SHARING_COPY.off}</p>
        <Button size="sm" loading={pending} onClick={create} className={styles.inlineStart}>
          {LINK_SHARING_COPY.enable}
        </Button>
      </div>
    );
  }

  const expiresText =
    link.expiresAt == null
      ? LINK_SHARING_COPY.noExpiry
      : formatDateTime(link.expiresAt, { zone: true });

  return (
    <div className={styles.inlineControl}>
      <p className="fx-form-hint">{LINK_SHARING_COPY.anyoneNote}</p>

      {/* A refused clipboard is a nuisance, not a dead end: the field is selectable. */}
      <div className={styles.inlineRow}>
        <Input
          type="text"
          inputClassName={styles.monoValue}
          value={url}
          readOnly
          onFocus={(e) => e.currentTarget.select()}
          aria-label={LINK_SHARING_COPY.title}
        />
        <CopyButton value={url} label={LINK_SHARING_COPY.copy} />
      </div>

      <div className={styles.inlineRow}>
        {/* A div, not a <label>: the select's popover renders inside it, and a
            label would reopen the panel on every option click. */}
        <div className={styles.inlineRow}>
          <span id={expiryLabelId} className="fx-form-hint">
            {LINK_SHARING_COPY.expiryLabel}
          </span>
          <SearchSelect
            aria-labelledby={expiryLabelId}
            className="fx-select"
            disabled={pending}
            value=""
            onChange={(e) => {
              const preset = EXPIRY_PRESETS.find((p) => p.value === e.target.value);
              if (preset) changeExpiry(preset.days);
            }}
          >
            {/* The placeholder shows the CURRENT expiry; picking a preset sets a
                new one. Its empty value means "no change", so re-selecting it is
                a no-op rather than an accidental reset. */}
            <option value="">{expiresText}</option>
            {EXPIRY_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </SearchSelect>
        </div>
        <Button size="sm" variant="danger" disabled={pending} onClick={() => void revoke()}>
          {LINK_SHARING_COPY.revoke}
        </Button>
      </div>
    </div>
  );
}
