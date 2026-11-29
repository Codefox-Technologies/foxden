import type { Metadata } from "next";
import { asc } from "drizzle-orm";
import { notFound } from "next/navigation";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { aiReady } from "@/lib/ai/client";
import { generateDefinitionAction, renameFormAction } from "@/app/(admin)/forms/actions";
import { db } from "@/lib/db/client";
import { themePresets } from "@/lib/db/schema";
import { listFonts } from "@/lib/fonts/service";
import { getBuilderFormName, getBuilderSnapshot } from "@/lib/forms/admin";
import { listTemplateGallery } from "@/lib/templates/registry";
import { Builder } from "./Builder";
import { deletePresetAction, savePresetAction } from "./theme-actions";

export const metadata: Metadata = { title: "Build" };

export const dynamic = "force-dynamic";

export default async function BuildPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePageUser(`/forms/${id}/build`);

  const [initial, formName, presetRows, fonts, templates, aiOn] = await Promise.all([
    getBuilderSnapshot(id),
    getBuilderFormName(id),
    db
      .select({ id: themePresets.id, name: themePresets.name, theme: themePresets.theme })
      .from(themePresets)
      .orderBy(asc(themePresets.name), asc(themePresets.id)),
    listFonts(),
    listTemplateGallery(),
    // Generate is offered only when Admin's gateway would serve the `best` tier now,
    // not merely when Admin is connected (a fresh install answers 503).
    aiReady("best"),
  ]);
  if (!initial || formName === null) notFound();

  return (
    <Builder
      formId={id}
      aiConfigured={aiOn}
      formName={formName}
      initial={initial}
      renameForm={renameFormAction}
      themePresets={presetRows}
      installedFamilies={fonts.map((font) => font.family)}
      savePreset={savePresetAction}
      deletePreset={deletePresetAction}
      templates={templates}
      generateForm={generateDefinitionAction}
    />
  );
}
