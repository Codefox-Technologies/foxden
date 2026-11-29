import type { Metadata } from "next";
import { requireAdminPageUser } from "@/lib/auth/require";
import { AskSettings } from "@/components/settings/AskSettings";
import { SearchSettings } from "@/components/settings/SearchSettings";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "Search and Ask" };

/**
 * Settings, Search and Ask, a manager's: whether search finds pages by what they mean as well as by their words
 * (0052), and whether people can ask a question of the pages they can read (§13.2). Each is one switch that saves as
 * it is flipped. Anyone else is answered as if the page were not there.
 */
export default async function SearchSettingsPage() {
  await requireAdminPageUser();
  return (
    <SettingsFrame page="search" manage description="How people find what is written here: by searching, and by asking a question.">
      <SearchSettings />
      <AskSettings />
    </SettingsFrame>
  );
}
