"use client";

import { useState } from "react";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { appDisplayName } from "@/components/app-mark";
import { Select } from "@/components/ui";
import { levelLabel, levelsLeastFirst } from "@/lib/access-words";

/**
 * One control for the (app, role) pair, because a role is never a value on its
 * own.
 *
 * **This is the "no mapping between apps" rule made visible.** Two coupled
 * dropdowns — pick an app, then pick a role — imply that "role" is a concept
 * the suite has, with per-app options. It is not: Fennec's `admin` and Arctic's
 * `admin` are unrelated permission sets in unrelated codebases that happen to
 * have converged on one spelling, and the moment they share a dropdown someone
 * will add a translation table between them. Here a role cannot be selected
 * except as half of a pair naming its app — which is also what keeps the
 * matching spellings from reading as one option.
 *
 * The two hidden inputs are what the server action reads. They are kept in
 * state rather than derived at submit time so that a form restored by the
 * browser's back button carries a consistent pair.
 */
export function AppRoleSelect({ apps }: { apps: readonly AppId[] }) {
  const [pair, setPair] = useState("");
  const [app = "", role = ""] = pair.split(":");

  return (
    <>
      <Select
        name="appRolePair"
        required
        value={pair}
        onChange={(event) => setPair(event.target.value)}
        aria-label="Product and level"
      >
        <option value="" disabled>
          Select a product and level…
        </option>
        {apps.map((appId) => (
          <optgroup key={appId} label={appDisplayName(appId)}>
            {levelsLeastFirst(appId).map((roleName) => (
              <option key={`${appId}:${roleName}`} value={`${appId}:${roleName}`}>
                {appDisplayName(appId)} · {levelLabel(appId, roleName)}
              </option>
            ))}
          </optgroup>
        ))}
      </Select>

      {/* What the action reads first. Empty until a pair is chosen, so a
          submitted-but-unselected form is refused with "app is required"
          rather than writing a half-formed grant. Without JavaScript they
          stay empty and the action splits `appRolePair` instead. */}
      <input type="hidden" name="app" value={app} />
      <input type="hidden" name="role" value={role} />
    </>
  );
}
