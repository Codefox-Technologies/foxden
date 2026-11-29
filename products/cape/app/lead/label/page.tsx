import { requireLeadPage } from "@/lib/auth/page-roles";
import Label from "./Label";
export const metadata = { title: "Label outcomes (blind)" };
export default async function Page() {
  await requireLeadPage("/lead/label");
  // Label draws its own page (`fx-page cape-page`), as Calls and Reports do.
  return <Label />;
}
