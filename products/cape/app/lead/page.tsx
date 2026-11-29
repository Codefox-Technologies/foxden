import { requireLeadPage } from "@/lib/auth/page-roles";
import Team from "./Team";
export const metadata = { title: "Team" };
export default async function Page() {
  await requireLeadPage("/lead");
  // Team draws its own page (`fx-page cape-page`), as Calls and Reports do.
  return <Team />;
}
