import { requireManagerPage } from "@/lib/auth/page-roles";
import Calling from "./Calling";
export const metadata = { title: "Calling rules" };
export default async function Page() {
  await requireManagerPage();
  return <Calling />;
}
