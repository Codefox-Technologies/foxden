import type { Metadata } from "next";
import { and, count, eq, isNotNull } from "drizzle-orm";
import { requireAdminPageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { spaces } from "@/lib/db/schema";
import { listSpaceTypes, SPACE_LINK_TARGETS } from "@/lib/spaces/types";
import { organisationTemplates } from "@/lib/templates/list";
import { DeleteSpaceType, SpaceTypeForm, type SpaceTypeValues } from "@/components/settings/SpaceTypeForm";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { SpaceMark } from "@/components/spaces/SpaceMark";
import { typeMarkOf } from "@/components/spaces/type-mark";
import { linkWords } from "@/components/spaces/type-words";
import { Accordion } from "@/packages/brand/react/Navigation";

export const metadata: Metadata = { title: "Space types" };

const spacesWords = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "space" : "spaces"}`;

const NEW_TYPE: SpaceTypeValues = {
  key: null, singular: "", plural: "", look: "icon", icon: "shelf", emoji: null, link: "", holdsRooms: true, outsideSharing: true, forOneParty: false,
  defaultVisibility: "private", agents: "write", startingTemplateId: "",
};

/** A manager's page; anyone else is answered as if it were not there. */
export default async function SpaceTypesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAdminPageUser();
  const db = getDb();
  const [types, templates, linkedRows, q] = await Promise.all([
    listSpaceTypes(db, user.organisationId),
    organisationTemplates(db, viewerOf(user)),
    db.select({ typeId: spaces.typeId, n: count() }).from(spaces).where(and(eq(spaces.organisationId, user.organisationId), isNotNull(spaces.linkedRecordId))).groupBy(spaces.typeId),
    searchParams,
  ]);
  const links = SPACE_LINK_TARGETS.map((l) => ({ value: `${l.app}:${l.recordType}`, label: `A ${linkWords(l)}` }));
  const starting = templates.map((t) => ({ id: t.id, title: t.title, spaceName: t.spaceName }));
  const faceOf = (key: string, plural: string) => typeMarkOf({ key, plural, look: "face", icon: null, emoji: null });
  const made = types.find((t) => t.key === q.made);
  const said = made ? `Added. ${made.plural} has a section in the sidebar once it holds a space: make one with New space.` : q.deleted === "1" ? "Deleted. Its spaces, if it had any, are in the type you chose." : null;
  return (
    <SettingsFrame page="space-types" manage description="What your company calls its spaces, and what each kind looks like and may do.">
      {said && (
        <div className="lib-banner" role="status">
          <span>{said}</span>
        </div>
      )}
      <Accordion
        fullWidth
        aria-label="Space types"
        defaultValue={types.length ? [] : ["new"]}
        items={[
          ...types.map((t) => ({
            value: t.key,
            title: (
              <span className="lib-look-now">
                <SpaceMark mark={typeMarkOf(t)} name={t.plural} slug={t.key} />
                {t.plural}
              </span>
            ),
            meta: spacesWords(t.spaces),
            content: (
              <div className="lib-stack">
                <SpaceTypeForm
                  values={{ ...t, link: t.link ? `${t.link.app}:${t.link.recordType}` : "", startingTemplateId: t.startingTemplateId ?? "" }}
                  links={links}
                  templates={starting}
                  faceMark={faceOf(t.key, t.plural)}
                />
                <DeleteSpaceType
                  typeKey={t.key}
                  plural={t.plural}
                  held={t.spaces}
                  linked={linkedRows.find((r) => r.typeId === t.id)?.n ?? 0}
                  linkWords={linkWords(t.link)}
                  others={types.filter((o) => o.key !== t.key).map((o) => ({ key: o.key, plural: o.plural, sameLink: !!t.link && o.link?.app === t.link.app && o.link.recordType === t.link.recordType }))}
                />
              </div>
            ),
          })),
          { value: "new", title: "New space type", content: <SpaceTypeForm values={NEW_TYPE} links={links} templates={starting} faceMark={faceOf("", "Your spaces")} /> },
        ]}
      />
    </SettingsFrame>
  );
}
