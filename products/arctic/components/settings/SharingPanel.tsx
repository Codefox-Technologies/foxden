"use client";
import {
  SHARING_COPY,
  VISIBILITY_COPY,
  VISIBILITY_FIELD,
  VISIBILITY_ORDER,
} from "@codefox/shared/access";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";

/**
 * What the three sharing levels mean.
 *
 * Not admin-only, and that is the point of it being its own section. The
 * default-level *control* is an admin's (it lives in Organization); this panel
 * is the answer to "who saw my meeting?", which is a question a member asks and
 * currently has nowhere to look. `ACCESS_SETTINGS_IA` marks it `adminOnly:
 * false` for exactly this reason, in all three products.
 *
 * Every word is `VISIBILITY_COPY`, so the explanation a member reads here is
 * literally the same sentence the picker shows them on a meeting — and the same
 * one Corsac shows on a document.
 */
export function SharingPanel() {
  return (
    <SettingsGroup title={SHARING_COPY.title} description={SHARING_COPY.blurb} className="mb-8 last:mb-0">
      {VISIBILITY_ORDER.map((v) => (
        <SettingsRow key={v} label={VISIBILITY_COPY[v].label} hint={VISIBILITY_COPY[v].audience} />
      ))}
      <SettingsRow label="People named on a meeting" hint={VISIBILITY_FIELD.help} />
    </SettingsGroup>
  );
}
