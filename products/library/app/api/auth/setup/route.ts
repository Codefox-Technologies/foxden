import { firstBoot } from "@/lib/auth/codefox";
import { signIn } from "@/lib/auth/cookies";
import { bootstrapAdmin, setupTokenOk } from "@/lib/auth/provision";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";

/**
 * The password first boot: the first account becomes the admin, and only while nobody exists. Shut
 * whenever a door proves the address (`firstBoot`): then `SEED_OWNER_EMAIL` signing in is first boot.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const back = (path: string) => Response.redirect(new URL(path, env().BASE_URL), 303);
  if (firstBoot().by !== "password") return back("/setup");
  const form = await req.formData();
  if (!setupTokenOk(form.get("token"))) return back("/setup?error=token");
  let admin;
  try {
    admin = await bootstrapAdmin(getDb(), {
      email: String(form.get("email") ?? ""),
      name: String(form.get("name") ?? ""),
      password: String(form.get("password") ?? ""),
    });
  } catch {
    return back("/setup?error=password");
  }
  if (!admin) return back("/login");
  await signIn(admin, req);
  return back("/");
}
