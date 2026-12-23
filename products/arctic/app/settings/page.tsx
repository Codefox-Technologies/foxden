import { redirect } from "next/navigation";
import { DEFAULT_SECTION } from "@/components/settings/sections";

export default function SettingsIndex() {
  redirect(`/settings/${DEFAULT_SECTION}`);
}
