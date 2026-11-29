"use client";

import type { ActionState } from "@codefox/shared/http/action";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { FontCatalogEntry } from "@/lib/fonts/catalog";
import { Button } from "@/packages/brand/react/controls";
import { SettingsGroup, SettingsRow } from "@/packages/brand/react/Frame";
import { List, ListItem } from "@/packages/brand/react/List";
import { Accordion } from "@/packages/brand/react/Navigation";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

export interface InstalledFontView {
  id: string;
  family: string;
  weights: number[];
}

export function FontsCard({
  catalog,
  installed,
  install,
  remove,
}: {
  catalog: ReadonlyArray<FontCatalogEntry>;
  installed: InstalledFontView[];
  install: (catalogId: string) => Promise<ActionState>;
  remove: (id: string) => Promise<ActionState>;
}) {
  const [pendingId, setPendingId] = useState<string>();
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const installedFamilies = new Set(installed.map((font) => font.family));

  function run(id: string, action: () => Promise<ActionState>, success: string) {
    setPendingId(id);
    startTransition(async () => {
      try {
        const result = await action();
        if (result.error) {
          toastError("Could not install the font", result.error);
          return;
        }
        toast(success, { tone: "success" });
        router.refresh();
      } catch (err) {
        if (isRedirect(err)) throw err;
        toastError("Could not install the font", err);
      } finally {
        setPendingId(undefined);
      }
    });
  }

  return (
    <SettingsGroup
      title="Fonts"
      description="Install fonts once for this instance, then choose them from any form's theme. Catalog fonts are licensed under the SIL Open Font License (OFL) and are served by this instance."
    >
      {installed.length > 0 ? installed.map((font) => (
        <SettingsRow
          key={font.id}
          label={font.family}
          hint={`Weights ${font.weights.join(", ")}`}
          control={
            <RowActions
              label={`Actions for ${font.family}`}
              actions={[
                {
                  label: "Remove",
                  tone: "danger",
                  run: () => remove(font.id),
                  confirm: {
                    title: `Remove ${font.family}?`,
                    message: `${font.family} is no longer served by this instance, and form themes that use it fall back to another font until it is installed again.`,
                    confirmLabel: `Remove ${font.family}`,
                  },
                  done: `${font.family} removed`,
                },
              ]}
            />
          }
        />
      )) : <SettingsRow label="Installed" hint="No fonts installed yet." />}

      {/* Sixteen rows were most of the Settings page on a phone, for a thing
          done once per instance. The catalog folds until it is wanted. */}
      <div className="px-4 py-3">
        <Accordion
          type="multiple"
          flush
          items={[{
            value: "catalog",
            title: "OFL catalog",
            meta: `${catalog.length} fonts`,
            content: (
              <List label="OFL catalog">
                {catalog.map((font) => {
                  const isInstalled = installedFamilies.has(font.family);
                  const isPending = pending && pendingId === font.id;
                  return (
                    <ListItem
                      key={font.id}
                      title={font.family}
                      trail={
                        <Button
                          type="button"
                          size="sm"
                          disabled={pending || isInstalled}
                          onClick={() => run(font.id, () => install(font.id), `${font.family} installed`)}
                        >
                          {isInstalled ? "Installed" : isPending ? "Installing…" : "Install"}
                        </Button>
                      }
                    />
                  );
                })}
              </List>
            ),
          }]}
        />
      </div>
    </SettingsGroup>
  );
}
