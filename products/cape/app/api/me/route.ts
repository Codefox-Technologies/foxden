import { consoleUser } from "@/lib/agent/api";
import { json } from "@/lib/admin/http";
import { productRole } from "@/lib/auth/roles";

export const dynamic = "force-dynamic";

/** Who is signed in, in the product's role words — the shell decides which destinations to show. */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  return json({ id: user.id, email: user.email, name: user.name || null, role: productRole(user) });
}
