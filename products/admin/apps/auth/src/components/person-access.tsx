"use client";

import { useEffect, useState } from "react";
import { APP_ROLE_VOCABULARY } from "@codefox/shared/auth/grants.ts";
import { NO_ACCESS, levelLabel, levelsLeastFirst } from "@/lib/access-words";
import { inSuite } from "@/lib/console-apps";
import { MANAGES, ownerIsBehind, ownerManages } from "@/modules/grants/owner-rule";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { ActionForm } from "@/components/action-form";
import { SuiteHead } from "@brand/react/SuiteHead";
import { appDisplayName } from "@/components/app-mark";
import { productName } from "@/lib/workspace-products";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Accordion } from "@brand/react/Navigation";
import { Button, Chip, Select } from "@brand/react/controls";
import { USES, USES_LABEL } from "@/components/access-levels";
import { readProductRolesAction, savePersonAccessAction } from "@/app/(console)/actions";

/**
 * Nothing is written until Save, which sends only the rows that changed: a select that saved on change would
 * change access on a keyboard user's way past an option.
 * While Admin's row says Owner, the product rows say so and offer no choice the service would refuse
 * (`modules/grants/owner-rule.ts`).
 */
interface PersonGrant {
  app: AppId;
  role: string;
}

export function PersonAccess({
  identityId,
  email,
  agent = false,
  suspended,
  grants: everyGrant,
  canWrite,
  availableApps,
  give,
}: {
  identityId: string;
  email: string;
  /** An agent is offered `member` only, and never Admin: the service refuses anything else. */
  agent?: boolean;
  suspended: boolean;
  grants: PersonGrant[];
  canWrite: boolean;
  availableApps: readonly AppId[];
  give?: string;
}) {
  // A grant for a product the suite does not ship is not drawn: the console never names it.
  const grants = everyGrant.filter((grant) => inSuite(grant.app));
  const held = (app: AppId) => grants.find((grant) => grant.app === app)?.role ?? "";
  const rolesFor = (app: AppId): readonly string[] =>
    agent ? APP_ROLE_VOCABULARY[app].filter((role) => role === "member") : levelsLeastFirst(app);
  // Also anything still held in a product no longer connected, so it can be taken away. Admin's own row is for
  // people only.
  const offered = availableApps.filter((app) => APP_ROLE_VOCABULARY[app].length > 0 && !(agent && app === "management"));
  const apps = [...offered, ...grants.map((grant) => grant.app).filter((app) => !offered.includes(app))];

  const [levels, setLevels] = useState<Partial<Record<AppId, string>>>(() => {
    const app = offered.find((id) => id === give && id !== "management");
    return app && held(app) === "" && rolesFor(app).includes(USES) ? { [app]: USES } : {};
  });
  const level = (app: AppId) => levels[app] ?? held(app);
  const owner = level("management") === "owner";
  // What the Owner rule sets is said, not offered. An Owner from before the rule keeps the control on a product
  // it has not reached, which can raise their level and not lower it.
  const asOwner = (app: AppId) =>
    owner && ownerManages(app) && availableApps.includes(app) && (held(app) === MANAGES || held("management") !== "owner");
  const behind = held("management") === "owner" && ownerIsBehind(grants, availableApps.filter(ownerManages)).length > 0;
  const changed = apps.filter((app) => !asOwner(app) && level(app) !== held(app));
  const everyApp = offered.filter((app) => app !== "management" && !asOwner(app) && level(app) === "" && rolesFor(app).includes(USES));

  // Each product's own record, asked once when the record opens: a product that has not applied the level yet,
  // or keeps a role of its own, is said beside the row.
  const [productRoles, setProductRoles] = useState<Partial<Record<AppId, string | null>>>({});
  const [follows, setFollows] = useState<Partial<Record<AppId, string>>>({});
  useEffect(() => {
    let cancelled = false;
    readProductRolesAction(identityId).then(
      (answer) => {
        if (cancelled) return;
        setProductRoles(answer.roles);
        setFollows(answer.scopes);
      },
      () => {
        // Unknown stays unknown: a failed probe must not break the record.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [identityId]);

  const differs = (app: AppId) => {
    const theirs = productRoles[app];
    return theirs != null && held(app) !== "" && theirs !== held(app) ? theirs : null;
  };

  const becomingOwner = owner && held("management") !== "owner";
  const leavingOwner = !owner && held("management") === "owner";
  const confirm = becomingOwner
    ? `Make ${email} an Owner?\n\nAn Owner can give and remove everything in Admin, including your own access, and can manage every product.`
    : leavingOwner
      ? `Change ${email} to ${level("management") ? levelLabel("management", level("management")) : NO_ACCESS} in Admin?\n\nThey keep the product access they have now, and it can be changed afterwards.`
      : changed.some((app) => level(app) === "")
        ? `Remove ${email} from ${changed.filter((app) => level(app) === "").map(appDisplayName).join(", ")}?\n\nThey lose it within a minute. Sessions already open stay valid until then.`
        : undefined;

  const rows = (
    <SettingsGroup>
      {apps.map((app) => {
        const theirs = differs(app);
        return (
          <SettingsRow
            key={app}
            className="admin-access-row"
            dense
            icon={<SuiteHead app={app} tile size={24} />}
            label={productName(app)}
            hint={
              app === "management"
                ? behind
                  ? "Does not manage every product yet. Give Owners every product on People."
                  : undefined
                : theirs
                  ? app in follows
                    ? // Each product folds Admin's live grants every five minutes, from a feed it polls each minute; a
                      // sign-in applies the level at once (roleScopeOf in modules/mirror/service.ts says the same).
                      `${appDisplayName(app)} applies this within a few minutes, or at once when they next sign in.`
                    : `${appDisplayName(app)} has them at ${levelLabel(app, theirs)} and keeps its own level.`
                  : undefined
            }
            control={
              asOwner(app) ? (
                <Chip tone="accent">{levelLabel(app, MANAGES)}, as Owner</Chip>
              ) : canWrite && !suspended ? (
                <Select
                  search={false}
                  className="admin-access-select"
                  name={`level:${app}`}
                  aria-label={`${productName(app)} level for ${email}`}
                  value={level(app)}
                  onChange={(event) => setLevels((current) => ({ ...current, [app]: event.target.value }))}
                >
                  <option value="">{NO_ACCESS}</option>
                  {rolesFor(app).map((role) => (
                    <option key={role} value={role}>
                      {levelLabel(app, role)}
                    </option>
                  ))}
                  {/* A level they hold that is no longer offered stays choosable. */}
                  {held(app) !== "" && !rolesFor(app).includes(held(app)) && <option value={held(app)}>{levelLabel(app, held(app))}</option>}
                </Select>
              ) : held(app) ? (
                <Chip tone="neutral">{levelLabel(app, held(app))}</Chip>
              ) : (
                <span className="fx-hint">{NO_ACCESS}</span>
              )
            }
          />
        );
      })}
    </SettingsGroup>
  );

  // Giving and removing access always reaches the product; the level word reaches somebody already in a product
  // only where that product follows Admin.
  const heldApps = apps.filter((app) => held(app) !== "");
  const how = heldApps.length > 0 && (
    <Accordion
      flush
      items={[{
        value: "access-rules",
        title: "How access changes apply",
        content: (
          <p className="fx-hint">
            Giving or removing access reaches a product within a minute.
            {heldApps.map((app) => follows[app]).filter(Boolean).map((text) => ` ${text}`).join("")}
            {heldApps.some((app) => !(app in follows)) &&
              ` ${heldApps.some((app) => app in follows) ? "Elsewhere, a" : "A"} changed level does not reach someone already in the product: each keeps its own, set on its own People page. Someone who has not signed in yet gets it on first sign-in.`}
          </p>
        ),
      }]}
    />
  );

  if (!canWrite) return <>{rows}{how}</>;
  if (suspended) {
    return (
      <>
        {rows}
        <p className="fx-hint">Suspended. Reinstate them before giving access.</p>
        {how}
      </>
    );
  }

  return (
    <ActionForm
      action={savePersonAccessAction}
      submitLabel={changed.length === 0 ? "Save access" : changed.length === 1 ? "Save 1 change" : `Save ${changed.length} changes`}
      tone="primary"
      confirm={confirm}
      className="admin-access-form"
    >
      {/* Every row posts its level, so the form works with scripts off; the action writes only what differs. */}
      <input type="hidden" name="identityId" value={identityId} />
      {/* Never lowers a level they hold. */}
      {everyApp.length > 0 && (
        <div className="mb-3">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setLevels((current) => ({ ...current, ...Object.fromEntries(everyApp.map((app) => [app, USES])) }))}
          >
            {USES_LABEL}
          </Button>
        </div>
      )}
      {rows}
      {how}
    </ActionForm>
  );
}
