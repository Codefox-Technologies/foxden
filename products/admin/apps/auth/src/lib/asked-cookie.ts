import { cookies } from "next/headers";
import { env } from "@/config/env";
import { ASKED_COOKIE, LINK_TTL_MS, readAsked, type Asked } from "@/modules/signin/asked";

/** What this browser asked the email sign-in form for (`modules/signin/asked.ts`), read from and written to its cookie. */
export async function getAsked(): Promise<Asked | null> {
  return readAsked((await cookies()).get(ASKED_COOKIE)?.value);
}

export async function setAsked(asked: Asked | null): Promise<void> {
  (await cookies()).set(ASKED_COOKIE, asked ? JSON.stringify(asked) : "", {
    httpOnly: true,
    sameSite: "lax",
    secure: env().APP_ORIGIN.startsWith("https://"),
    path: "/",
    maxAge: asked ? Math.floor(LINK_TTL_MS / 1000) : 0,
  });
}
