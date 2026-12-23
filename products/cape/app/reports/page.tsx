import { requirePageUser } from "@/lib/auth/require-page-user";
import { canLead } from "@/lib/auth/roles";
import Reports from "./Reports";

export const metadata = { title: "Statistics" };
export default async function Page({ searchParams }: { searchParams: Promise<{ person?: string }> }) {
  // Everyone's (the overhaul): an agent sees their own figures, a lead or a manager the team's or anyone's. The API
  // (`lib/reports/request.ts`) holds the same rule, so a hand-edited link cannot widen what an agent receives.
  const user = await requirePageUser();
  const { person } = await searchParams;
  return <Reports viewer={{ id: user.id, lead: canLead(user), admin: user.role === "admin" }}
    initialPerson={canLead(user) && typeof person === "string" ? person : ""} />;
}
