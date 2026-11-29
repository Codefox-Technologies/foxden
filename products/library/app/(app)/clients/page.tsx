import { notFound, redirect } from "next/navigation";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { companyType, spaceTypeBy } from "@/lib/spaces/types";

/**
 * `/clients`, the address under Fennec's company links (`/clients/<company>`), typed bare: the collection page of
 * the space type linked to Fennec companies (0043), whatever the organisation calls it. With none linked (Fennec not
 * connected), the starter Clients type the sidebar shows; with neither, the not-found page, in the rail.
 */
export default async function ClientsAddress() {
  const user = await requirePageUser();
  const db = getDb();
  const type = (await companyType(db, user.organisationId)) ?? (await spaceTypeBy(db, user.organisationId, { legacyKind: "client" }));
  if (!type) notFound();
  redirect(`/spaces/${encodeURIComponent(type.key)}`);
}
