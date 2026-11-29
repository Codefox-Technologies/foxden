// A layout is not an auth boundary in Next.js, so every gated page still calls one of these itself; they only keep
// the rule in one place. Anyone the page is not for goes back to the console.
import { redirect } from "next/navigation";
import type { User } from "@/lib/auth/bootstrap";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { canLead } from "@/lib/auth/roles";

/** A manager's page (everything under /admin): the stored role `admin`. */
export async function requireManagerPage(path: string): Promise<User> {
  const user = await requirePageUser(path);
  if (user.role !== "admin") redirect("/console");
  return user;
}

/** A team lead's page (Team, Label, Reports): the lead capability, which a manager also holds (DI B1). */
export async function requireLeadPage(path: string): Promise<User> {
  const user = await requirePageUser(path);
  if (!canLead(user)) redirect("/console");
  return user;
}
