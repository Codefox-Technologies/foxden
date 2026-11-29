"use client";
import { useCallback, useEffect, useState } from "react";
import {
  ORGANIZATION_COPY,
  VISIBILITY_COPY,
  VISIBILITY_ORDER,
  type Visibility,
} from "@codefox/shared/access";
import { Button, Input, Select } from "@brand/react/controls";
import { SkeletonText } from "@brand/react/Skeleton";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { toastError } from "@brand/react/Toaster";

/**
 * The organization's identity and its one default.
 *
 * Every product shows these fields, in this order — that is what
 * `ACCESS_SETTINGS_IA` fixes. What differs is how much of it is editable, and
 * Arctic's orgs are keyed by verified email domain (`lib/tenancy.ts`), so the
 * domain is a fact. The name is seeded from that domain ("acme.com" → "Acme")
 * and is the one identity field an admin can correct — it is what every
 * "Everyone at …" line in the app prints.
 *
 * With Codefox Admin connected the name is the company's, set there once for
 * every product (`lib/workspace-profile.ts`): it is shown as a fact with the
 * way to Admin, and no field is drawn.
 */

interface OrgPayload {
  orgId: string;
  name: string;
  /** Set while Codefox Admin holds the company's name: shown, never edited here. */
  nameFromAdmin?: { adminUrl: string } | null;
  domain: string;
  memberCount: number;
  defaultSharing: Visibility;
  canEdit: boolean;
}

export function OrganizationPanel() {
  const [data, setData] = useState<OrgPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await fetch("/api/settings/organization");
      if (res.ok) {
        setData(await res.json());
        return;
      }
      setLoadError("Could not load the organization: try again in a moment.");
    } catch {
      setLoadError("Could not load the organization: check your connection.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveName(value: string) {
    if (!data) return;
    const name = value.trim();
    if (!name || name === data.name) return;
    setBusy(true);
    setError(null);
    const res = await fetch("/api/settings/organization", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    }).catch((e: unknown) => e);
    if (res instanceof Response && res.ok) {
      // The label is resolved server-side into the brand context, so a reload
      // is what makes every "Everyone at …" line pick it up.
      window.location.reload();
      return;
    }
    const why = res instanceof Response ? (await res.json().catch(() => ({}))).error ?? "Could not save" : "Could not reach the server.";
    setError(why);
    toastError("Could not rename the workspace", why);
    setBusy(false);
  }

  async function save(level: Visibility) {
    if (!data) return;
    const previous = data.defaultSharing;
    setData({ ...data, defaultSharing: level });
    setBusy(true);
    setError(null);
    const res = await fetch("/api/settings/organization", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ defaultSharing: level }),
    }).catch(() => null);
    if (!res?.ok) {
      // Roll back rather than leave the control claiming a level that was
      // refused: a sharing default that looks saved and is not is the one
      // failure mode worth spending code on here.
      setData({ ...data, defaultSharing: previous });
      const why = (await res?.json().catch(() => ({})))?.error ?? (res ? "Could not save" : "Could not reach the server.");
      setError(why);
      toastError("Could not change the sharing default", why);
    }
    setBusy(false);
  }

  if (!data) {
    return (
      <SettingsGroup title={ORGANIZATION_COPY.title} description={ORGANIZATION_COPY.blurb} className="mb-8 last:mb-0">
        {loadError ? (
          <SettingsRow label="Couldn't load" hint={loadError}>
            <Button variant="ghost" size="sm" onClick={() => void load()}>
              Retry
            </Button>
          </SettingsRow>
        ) : (
          <div className="px-4 py-3.5">
            <SkeletonText lines={3} />
          </div>
        )}
      </SettingsGroup>
    );
  }

  return (
    <SettingsGroup title={ORGANIZATION_COPY.title} description={ORGANIZATION_COPY.blurb} className="mb-8 last:mb-0">
      <SettingsRow
        label={ORGANIZATION_COPY.nameLabel}
        hint={
          data.nameFromAdmin ? (
            <>
              Set in Codefox Admin, once for every product. A change there shows here within a minute.{" "}
              <a
                href={data.nameFromAdmin.adminUrl}
                className="text-primary underline-offset-2 hover:underline"
                target="_blank"
                rel="noreferrer"
              >
                Open Codefox Admin
              </a>
            </>
          ) : (
            "How the app refers to your organization."
          )
        }
      >
        {data.canEdit && !data.nameFromAdmin ? (
          <Input
            key={data.name}
            defaultValue={data.name}
            maxLength={60}
            disabled={busy}
            aria-label={ORGANIZATION_COPY.nameLabel}
            onBlur={(e) => void saveName(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            className="w-48"
          />
        ) : (
          <span className="text-sm text-foreground">{data.name || "Not set"}</span>
        )}
      </SettingsRow>
      <SettingsRow label={ORGANIZATION_COPY.domainLabel} hint={ORGANIZATION_COPY.domainHelp}>
        <span className="font-mono text-xs text-foreground">{data.domain || "Not set"}</span>
      </SettingsRow>
      <SettingsRow
        label={ORGANIZATION_COPY.memberCountLabel}
        hint="People who can sign in right now."
      >
        <span className="text-sm text-foreground">{data.memberCount}</span>
      </SettingsRow>
      <SettingsRow
        label={ORGANIZATION_COPY.defaultSharingLabel}
        hint={
          <>
            {ORGANIZATION_COPY.defaultSharingHelp}{" "}
            {VISIBILITY_COPY[data.defaultSharing].audience}
            {error && (
              <>
                {" "}
                <span className="text-danger">{error}</span>
              </>
            )}
          </>
        }
      >
        <Select
          value={data.defaultSharing}
          disabled={!data.canEdit || busy}
          onChange={(e) => save(e.target.value as Visibility)}
          aria-label={ORGANIZATION_COPY.defaultSharingLabel}
        >
          {VISIBILITY_ORDER.map((v) => (
            <option key={v} value={v}>
              {VISIBILITY_COPY[v].label}
            </option>
          ))}
        </Select>
      </SettingsRow>
    </SettingsGroup>
  );
}
