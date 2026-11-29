import { redirect } from "next/navigation";
import { DEFAULT_SECTION } from "@/components/settings/sections";

/** `/settings` is an alias for the first section, so the nav always has a match. */
export default function SettingsIndex() {
  redirect(`/settings/${DEFAULT_SECTION}`);
}
