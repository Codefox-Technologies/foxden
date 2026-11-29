import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { SpaceAddressForm } from "@/components/spaces/SpaceAddressForm";
import { SpaceLookForm } from "@/components/spaces/SpaceLookForms";
import { SpaceMark } from "@/components/spaces/SpaceMark";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { MANAGERS_ONLY, SpaceSettingsFrame } from "@/components/spaces/SpaceSettingsFrame";
import { GraphColourForm, SpaceNameForm } from "@/components/spaces/SpaceSettingsForms";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { spaces } from "@/lib/db/schema";
import { markOf } from "@/lib/spaces/look";
import { hueFor } from "@/packages/brand/react/person-hues";
import { settingsSpace } from "../load";

export const metadata: Metadata = { title: "Name and look" };

/**
 * What a space is called, where it lives and what it wears: its name, its address (`/s/<slug>`, which its managers
 * can tidy: the old one keeps working), its mark in the sidebar and lists (0043) and its colour in the graph (§7.4).
 */
export default async function SpaceLookPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ moved?: string }> }) {
  const { user, space, manages } = await settingsSpace(params, "look");
  const [{ graphColour }] = await getDb().select({ graphColour: spaces.graphColour }).from(spaces).where(eq(spaces.id, space.id));
  // Its look (0043): what it draws now, and what it would draw with no look of its own (its type's, or its face).
  const look = space.look.logo ? "logo" : space.look.emoji ? "emoji" : space.look.icon ? "icon" : "type";
  const typeMark = markOf({ ...space, look: { ...space.look, icon: null, emoji: null, logo: null } });
  const logoMark = space.look.logo ? ({ kind: "logo", sha256: space.look.logo, source: "upload" } as const) : null;
  const moved = (await searchParams).moved === "1";
  const linkedHint = space.linkedRecordId && space.type?.link ? ` It takes its ${space.type.link.app === "fennec" ? "Fennec " : ""}${space.type.link.recordType}'s name again if that changes.` : "";
  return (
    <SpaceSettingsFrame space={space} tab="look" userId={user.id} description={manages ? `What ${space.name} is called and what it wears.` : `What ${space.name} is called and what it wears. ${MANAGERS_ONLY}`}>
      {manages && (
        <SettingsCard id="space-name" title="Name and address" subtitle="Changing either breaks no link: the old address keeps opening it.">
          <div className="lib-stack lib-setting-body">
            <SpaceNameForm spaceId={space.id} name={space.name} hint={`What people see in the sidebar and in lists.${linkedHint}`} />
            <SpaceAddressForm spaceId={space.id} slug={space.slug} base={`${env().BASE_URL.replace(/^https?:\/\//, "").replace(/\/+$/, "")}/s/`} moved={moved} />
          </div>
        </SettingsCard>
      )}
      <SettingsCard id="space-look" title="Look" subtitle="What it wears in the sidebar and in lists.">
        {space.right === "manage" ? (
          <SpaceLookForm
            spaceId={space.id}
            name={space.name}
            slug={space.slug}
            current={{ look, icon: space.look.icon ?? "shelf", emoji: space.look.emoji ?? "" }}
            typeMark={typeMark}
            logoMark={logoMark}
            typeName={space.type?.plural ?? "a personal space"}
            hue={space.look.hue}
            defaultHue={hueFor(space.linkedRecordId ?? space.id)}
          />
        ) : (
          <p className="lib-look-now">
            <SpaceMark mark={markOf(space)} name={space.name} slug={space.slug} />
            {look === "type" ? `It wears what ${space.type?.plural ?? "its type"} wear.` : "Its managers chose its look."}
          </p>
        )}
      </SettingsCard>
      <SettingsCard id="space-graph" title="Colour in the graph" subtitle={`The colour its pages wear in the graph. Its name is on them whatever the colour.${manages ? " Choosing saves." : ""}`}>
        {manages ? <GraphColourForm spaceId={space.id} colour={graphColour} /> : <p>{graphColour === null ? "Coloured as its type is." : "Its managers chose its colour."}</p>}
      </SettingsCard>
    </SpaceSettingsFrame>
  );
}
