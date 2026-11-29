import type { Metadata } from "next";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { listSpaceTypes } from "@/lib/spaces/types";
import { SpacesCollection } from "./collection";

export const metadata: Metadata = { title: "All spaces" };

/**
 * All spaces: every shared space the person can open, whatever its type, in one list they can search, narrow and
 * order (collection.tsx), with the archived and deleted ones a tab away. A person's own space is not in it: it is the
 * first row of their sidebar.
 */
export default async function AllSpacesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const types = await listSpaceTypes(getDb(), user.organisationId);
  return <SpacesCollection viewer={viewerOf(user)} admin={user.role === "admin"} type={null} types={types} query={await searchParams} />;
}
