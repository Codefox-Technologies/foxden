"use client";

import { useState } from "react";
import { APP_ROLE_VOCABULARY } from "@codefox/shared/auth/grants.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Button, Select } from "@brand/react/controls";
import { SuiteHead } from "@brand/react/SuiteHead";
import { NO_ACCESS, levelLabel, levelsLeastFirst } from "@/lib/access-words";
import { productName } from "@/lib/workspace-products";

/**
 * Each row posts `level:<app>`; both presses only fill rows in, and nothing is saved before the one Save.
 * - **Every app** sets each untouched product to its own word `member`, never another app's word turned into
 * its own. Admin's row is never touched.
 * - **Same as** copies another person's products. Their level for Admin is not copied: nobody becomes an Owner
 * by resemblance.
 */

/** Every product's vocabulary has this word. */
export const USES = "member";

export const USES_LABEL = `Every app: ${levelLabel("fennec", USES)}`;

export interface LevelModel {
  id: string;
  name: string;
  apps: ReadonlyArray<{ app: AppId; role: string }>;
}

export function AccessLevels({
  apps,
  models,
  several = false,
  idPrefix,
  onLevels,
}: {
  apps: readonly AppId[];
  models: readonly LevelModel[];
  /**
   * For people who are already here: a row left alone leaves each person as they are, and `none` takes the
   * product away. Without it an untouched row is No access.
   */
  several?: boolean;
  idPrefix: string;
  onLevels?: (levels: Partial<Record<AppId, string>>) => void;
}) {
  const offered = apps.filter((app) => APP_ROLE_VOCABULARY[app].length > 0);
  const products: readonly AppId[] = offered.filter((app) => app !== "management");
  const [levels, setOwn] = useState<Partial<Record<AppId, string>>>({});
  const [like, setLike] = useState("");
  const setLevels = (next: Partial<Record<AppId, string>>) => {
    setOwn(next);
    onLevels?.(next);
  };
  const set = (next: Partial<Record<AppId, string>>) => {
    setLevels(next);
    setLike("");
  };
  const chosen = offered.filter((app) => (levels[app] ?? "") !== "").length;

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          // Only the rows still untouched: a press never lowers a level the Owner has already chosen.
          onClick={() => set({ ...levels, ...Object.fromEntries(products.filter((app) => (levels[app] ?? "") === "" && APP_ROLE_VOCABULARY[app].includes(USES)).map((app) => [app, USES])) })}
        >
          {USES_LABEL}
        </Button>
        {models.length > 0 && (
          <Select
            aria-label="Same access as another person"
            className="admin-access-select"
            value={like}
            onChange={(event) => {
              const model = models.find((person) => person.id === event.target.value);
              if (!model) return setLike("");
              setLevels({
                ...(levels.management ? { management: levels.management } : {}),
                ...Object.fromEntries(model.apps.filter((grant) => products.includes(grant.app)).map((grant) => [grant.app, grant.role])),
              });
              setLike(model.id);
            }}
          >
            <option value="">Same as…</option>
            {models.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </Select>
        )}
        {chosen > 0 && (
          <Button type="button" size="sm" variant="ghost" onClick={() => set({})}>
            Clear
          </Button>
        )}
      </div>
      <SettingsGroup>
        {offered.map((app) => (
          <SettingsRow
            key={app}
            className="admin-access-row"
            dense
            icon={<SuiteHead app={app} tile size={24} />}
            label={productName(app)}
            control={
              <Select
                id={`${idPrefix}-${app}`}
                aria-label={`Level in ${productName(app)}`}
                search={false}
                className="admin-access-select"
                name={`level:${app}`}
                value={levels[app] ?? ""}
                onChange={(event) => set({ ...levels, [app]: event.target.value })}
              >
                <option value="">{several ? "Leave as it is" : NO_ACCESS}</option>
                {several && <option value="none">{NO_ACCESS}</option>}
                {levelsLeastFirst(app).map((role) => (
                  <option key={role} value={role}>
                    {levelLabel(app, role)}
                  </option>
                ))}
              </Select>
            }
          />
        ))}
      </SettingsGroup>
    </div>
  );
}
