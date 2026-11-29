import { requireLeadPage } from "@/lib/auth/page-roles";
import Reports from "./Reports";

export const metadata = { title: "Reports" };
export default async function Page() {
  // Leads and admins (plan 02 P4); the API refuses everyone else too. An admin also gets the week, a custom range and the export.
  const user = await requireLeadPage("/reports");
  return <Reports isAdmin={user.role === "admin"} />;
}
