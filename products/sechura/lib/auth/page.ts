import { headers } from "next/headers";
import { loginPathWithReturn, REQUEST_PATH_HEADER } from "@codefox/shared/auth/return-path.ts";
// A layout is not an auth boundary: every page and server action calls this itself.
import { redirect } from "next/navigation";
import type { Actor } from "@/lib/access/actor";
import { currentActor } from "./cookies";

export async function requirePageActor(nextPath?: string): Promise<Actor> {
  const actor = await currentActor();
  if (!actor) redirect(loginPathWithReturn((await headers()).get(REQUEST_PATH_HEADER) ?? nextPath));
  return actor;
}
