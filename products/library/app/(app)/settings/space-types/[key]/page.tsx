import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireAdminPageUser, viewerOf } from "@/lib/auth/require";
import { organisationTemplates } from "@/lib/templates/list";
import { and, count, eq, isNotNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { spaces } from "@/lib/db/schema";
import { COLLECTION_COLUMNS, DEFAULT_STALE_DAYS, listSpaceTypes, SPACE_LINK_TARGETS } from "@/lib/spaces/types";
import { DeleteSpaceType, SpaceTypeEditor, type TypeEditorValues } from "@/components/settings/SpaceTypeEditor";
import { FillFromStartingTemplate } from "@/components/settings/FillFromStartingTemplate";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { typeMarkOf } from "@/components/spaces/type-mark";
import { linkWords } from "@/components/spaces/type-words";

type Params = { params: Promise<{ key: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const user = await requireAdminPageUser();
  const key = decodeURIComponent((await params).key);
  if (key === "new") return { title: "New space type" };
  const type = (await listSpaceTypes(getDb(), user.organisationId)).find((t) => t.key === key);
  return { title: type?.plural ?? "Not found" };
}

/** What a new type starts as: the house icon, every space shown, private, a disc, its pages and members listed, AI saving at once. */
const NEW_TYPE: TypeEditorValues = {
  key: null,
  singular: "",
  plural: "",
  railCap: null,
  goLetters: true,
  look: "icon",
  icon: "shelf",
  emoji: null,
  link: "",
  holdsRooms: true,
  outsideSharing: true,
  forOneParty: false,
  defaultVisibility: "private",
  graphSlot: 1,
  columns: ["pages", "members", "updated"],
  agents: "write",
  startingTemplateId: "",
  staleAfterDays: DEFAULT_STALE_DAYS,
  instructionsTemplateId: "",
  linkMentions: "suggest",
};

/**
 * One space type's editor, or a new one's (`/settings/space-types/new`), an admin's: its names, sidebar, look, link,
 * capabilities and columns (`SpaceTypeEditor`), and deleting it, which moves its spaces to another type first when it
 * holds any. Anyone else is answered as if the page were not there.
 */
export default async function SpaceTypePage({ params, searchParams }: Params) {
  const user = await requireAdminPageUser();
  const key = decodeURIComponent((await params).key);
  const types = await listSpaceTypes(getDb(), user.organisationId);
  const type = key === "new" ? null : types.find((t) => t.key === key);
  if (key !== "new" && !type) notFound();
  const made = (await searchParams).made === "1";
  const linked = type ? (await getDb().select({ n: count() }).from(spaces).where(and(eq(spaces.typeId, type.id), isNotNull(spaces.linkedRecordId))))[0]!.n : 0;
  const values: TypeEditorValues = type
    ? {
        key: type.key,
        singular: type.singular,
        plural: type.plural,
        railCap: type.railCap,
        goLetters: type.goLetters,
        look: type.look,
        icon: type.icon,
        emoji: type.emoji,
        link: type.link ? `${type.link.app}:${type.link.recordType}` : "",
        holdsRooms: type.holdsRooms,
        outsideSharing: type.outsideSharing,
        forOneParty: type.forOneParty,
        defaultVisibility: type.defaultVisibility,
        graphSlot: type.graphSlot,
        columns: type.columns,
        agents: type.agents,
        startingTemplateId: type.startingTemplateId ?? "",
        staleAfterDays: type.staleAfterDays,
        instructionsTemplateId: type.instructionsTemplateId ?? "",
        linkMentions: type.linkMentions,
      }
    : NEW_TYPE;
  // What a new space may start from: the organisation's templates the admin can open (§7.5).
  const templates = await organisationTemplates(getDb(), viewerOf(user));
  const starting = type?.startingTemplateId ? templates.find((t) => t.id === type.startingTemplateId) : undefined;
  const links = SPACE_LINK_TARGETS.map((l) => ({ value: `${l.app}:${l.recordType}`, label: `A ${linkWords(l)}` }));
  return (
    <SettingsFrame
      page="space-types"
      manage
      crumb={type ? type.plural : "New space type"}
      description={type ? `${type.spaces === 1 ? "1 space" : `${type.spaces.toLocaleString("en-GB")} spaces`} of this type. Its names, its look and what its spaces may do.` : "A new kind of space: its names, its look and what its spaces may do."}
    >
      {made && (
        <div className="lib-banner" role="status">
          <span>Added. It has a section in the sidebar once it holds a space: make one with New space.</span>
        </div>
      )}
      <section className="lib-section" aria-label={type ? type.plural : "New space type"}>
        <SpaceTypeEditor
          values={values}
          columns={COLLECTION_COLUMNS}
          links={links}
          templates={templates.map((t) => ({ id: t.id, title: t.title, spaceName: t.spaceName }))}
          faceMark={typeMarkOf({ key: type?.key ?? "", plural: values.plural || "Your spaces", look: "face", icon: null, emoji: null })}
        />
      </section>
      {type && starting && type.spaces > 0 && (
        <SettingsCard id="type-fill" title="Spaces made before" subtitle={`A new space in ${type.plural} starts from ${starting.title}. The ${type.spaces === 1 ? "space" : `${type.spaces} spaces`} made before can take the pages of it they lack. Nothing they hold moves or changes.`} actions={<FillFromStartingTemplate typeKey={type.key} />} />
      )}
      {type && (
        <SettingsCard id="type-delete" title={`Delete ${type.plural}`} subtitle={type.spaces ? "Its spaces move to another type first, with their pages, people and rooms." : "It holds no spaces."}>
          <DeleteSpaceType
            typeKey={type.key}
            plural={type.plural}
            held={type.spaces}
            linked={linked}
            linkWords={linkWords(type.link)}
            others={types.filter((t) => t.key !== type.key).map((t) => ({ key: t.key, plural: t.plural, sameLink: !!type.link && t.link?.app === type.link.app && t.link.recordType === type.link.recordType }))}
          />
        </SettingsCard>
      )}
    </SettingsFrame>
  );
}
