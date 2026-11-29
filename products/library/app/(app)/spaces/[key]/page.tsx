import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { listSpaceTypes } from "@/lib/spaces/types";
import { SpacesCollection } from "../collection";

type Params = { params: Promise<{ key: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const user = await requirePageUser();
  const { key } = await params;
  const type = (await listSpaceTypes(getDb(), user.organisationId)).find((t) => t.key === decodeURIComponent(key)) ?? null;
  return { title: type?.plural ?? "Not found" };
}

/**
 * A type's collection page (0043), the page its rail section's All row opens: its spaces as the list of spaces draws
 * them (collection.tsx), under the type's own names and with the columns its type shows. No such type is a 404.
 */
export default async function SpaceTypeCollectionPage({ params, searchParams }: Params) {
  const user = await requirePageUser();
  const { key } = await params;
  const types = await listSpaceTypes(getDb(), user.organisationId);
  const type = types.find((t) => t.key === decodeURIComponent(key));
  if (!type) notFound();
  return <SpacesCollection viewer={viewerOf(user)} admin={user.role === "admin"} type={type} types={types} query={await searchParams} />;
}
