import type { Metadata } from "next";
import Link from "next/link";
import { requireAdminPageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { listSpaceTypes } from "@/lib/spaces/types";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { SpaceMark } from "@/components/spaces/SpaceMark";
import { typeMarkOf } from "@/components/spaces/type-mark";
import { linkWords } from "@/components/spaces/type-words";
import { inSentence } from "@/components/shell/rail-sections";
import { PlusIcon } from "@/components/icons";
import { buttonClass } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { SpaceTypeList } from "@/components/settings/SpaceTypeList";

export const metadata: Metadata = { title: "Space types" };

const spacesWords = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "space" : "spaces"}`;

/**
 * Settings, Space types, a manager's (0043; the owner's ruling: a company's vocabulary is configuration,
 * never code): the company's kinds of space in the order the sidebar shows them, which is changed here by moving a
 * row (`SpaceTypeList`), each with how many spaces it holds, how the sidebar shows it and the record it is linked to;
 * each opens its editor, and a new one is one button away. Anyone else is answered as if the page were not there.
 */
export default async function SpaceTypesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAdminPageUser();
  const types = await listSpaceTypes(getDb(), user.organisationId);
  const deleted = (await searchParams).deleted === "1";
  return (
    <SettingsFrame
      page="space-types"
      manage
      description="What your company calls its spaces, and what each kind looks like and may do."
      actions={
        <Link className={buttonClass({ variant: "primary" })} href="/settings/space-types/new">
          <PlusIcon />
          New space type
        </Link>
      }
    >
      {deleted && (
        <div className="lib-banner" role="status">
          <span>Deleted. Its spaces, if it had any, are in the type you chose.</span>
        </div>
      )}
      <section className="lib-section" aria-labelledby="space-types">
        <SectionHead title={<span id="space-types">In the sidebar&apos;s order</span>} count={types.length} aside={types.length > 1 ? "Drag a row, or use its arrows, to move it." : undefined} />
        <SpaceTypeList
          types={types.map((t) => ({
            id: t.key,
            label: t.plural,
            singular: t.singular,
            mark: <SpaceMark mark={typeMarkOf(t)} name={t.plural} slug={t.key} />,
            spaces: spacesWords(t.spaces),
            sidebar: t.railCap === null ? "Shows every space" : `Shows ${t.railCap}, then All ${inSentence(t.plural)}`,
            link: linkWords(t.link),
          }))}
        />
      </section>
    </SettingsFrame>
  );
}
