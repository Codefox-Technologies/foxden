import { requireManagerPage } from "@/lib/auth/page-roles";
import { peopleAdminUrl } from "@/lib/config/env";
import Users from "./Users";
export const metadata = { title: "People" };
export default async function Page() {
  await requireManagerPage("/admin/users");
  // PEOPLE_MANAGED_BY=admin: a read-only roster pointing at Codefox Admin's People page.
  return <Users adminPeopleUrl={peopleAdminUrl()} />;
}
