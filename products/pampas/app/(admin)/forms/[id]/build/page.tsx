import type { Metadata } from "next";
import { asc } from "drizzle-orm";
import { notFound } from "next/navigation";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { installFontAction, renameFormAction } from "@/app/(admin)/forms/actions";
import { db } from "@/lib/db/client";
import { themePresets } from "@/lib/db/schema";
import { FONT_CATALOG } from "@/lib/fonts/catalog";
import { listFonts } from "@/lib/fonts/service";
import { getBuilderFormName, getBuilderSnapshot } from "@/lib/forms/admin";
import { Builder } from "./Builder";
import { deletePresetAction, savePresetAction } from "./theme-actions";

export const metadata: Metadata = { title: "Build" };

export const dynamic = "force-dynamic";

export default async function BuildPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ view?: string; history?: string }>;
}) {
  const [{ id }, { view, history }] = await Promise.all([params, searchParams]);
  const user = await requirePageUser(`/forms/${id}/build`);

  const [initial, formName, presetRows, fonts] = await Promise.all([
    getBuilderSnapshot(id),
    getBuilderFormName(id),
    db
      .select({ id: themePresets.id, name: themePresets.name, theme: themePresets.theme })
      .from(themePresets)
      .orderBy(asc(themePresets.name), asc(themePresets.id)),
    listFonts(),
  ]);
  if (!initial || formName === null) notFound();

  return (
    <Builder
      formId={id}
      formName={formName}
      initial={initial}
      renameForm={renameFormAction}
      themePresets={presetRows}
      installedFamilies={fonts.map((font) => font.family)}
      fontCatalog={user.role === "admin" ? FONT_CATALOG.map(({ id: fontId, family }) => ({ id: fontId, family })) : []}
      installFont={installFontAction}
      savePreset={savePresetAction}
      deletePreset={deletePresetAction}
      initialView={view === "logic" ? "logic" : "questions"}
      initialHistory={history === "1"}
    />
  );
}
