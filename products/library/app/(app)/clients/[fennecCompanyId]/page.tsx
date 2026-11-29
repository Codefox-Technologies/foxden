import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { readableClientSpace } from "@/lib/integrations/fennec/client-spaces";
import { companyType } from "@/lib/spaces/types";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs } from "@/components/shell/Crumbs";

export const metadata: Metadata = { title: "Not found" };

type Params = { params: Promise<{ fennecCompanyId: string }> };

/**
 * Where Fennec's company record links (`libraryClientSpacePath`, kept for good): the space for that company, in the
 * type linked to Fennec companies (0043), for a member who can open it. Missing and unreadable read the same, so the
 * page neither confirms nor denies one (§7.5), in the type's own words.
 */
export default async function ClientSpaceLink({ params }: Params) {
  const user = await requirePageUser();
  const slug = await readableClientSpace(getDb(), viewerOf(user), (await params).fennecCompanyId);
  if (slug) redirect(`/s/${slug}`);
  const type = await companyType(getDb(), user.organisationId);
  const one = type?.singular ?? "Space";
  return (
    <div className="lib-page">
      <Crumbs items={type ? [{ label: type.plural, href: `/spaces/${type.key}` }, { label: one }] : [{ label: one }]} />
      <PageBand>
        <PageHeader title={one} />
      </PageBand>
      <EmptyState
        bare
        moment="notFound"
        title={type ? `No space in ${type.plural} for this company that you can open` : "No space here for this company"}
        hint={type ? "It may not have one yet, or its managers have kept it to themselves. Someone managing it can add you." : "No space type here is linked to Fennec companies. A manager can link one in Settings, Space types."}
        action={<Link className="fx-btn" href="/">Go home</Link>}
      />
    </div>
  );
}
