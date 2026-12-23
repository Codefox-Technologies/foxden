import { redirect } from "next/navigation";
import { requireManagerPage } from "@/lib/auth/page-roles";
import { peopleAdminUrl } from "@/lib/config/env";
import Users from "./Users";
export const metadata = { title: "People" };
export default async function Page() {
  await requireManagerPage();
  // A setting has one home (product owner): while Foxden Admin manages people
  // (PEOPLE_MANAGED_BY=admin), People is Admin's page, so this address leads there as the menu's row does. Running
  // alone, Cape keeps its own list.
  const adminPeople = peopleAdminUrl();
  if (adminPeople) redirect(adminPeople);
  return <Users />;
}
