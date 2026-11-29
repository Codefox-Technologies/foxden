import { getTranslations } from "next-intl/server";
import { RecordNotFound } from "@/components/route-states";

/** A task goes with the record it hung off (the foreign keys cascade), so a dead link is usually that. */
export default async function TaskNotFound() {
  const t = await getTranslations("tasks.detail.notFound");
  return (
    <RecordNotFound
      title={t("title")}
      hint={t("hint")}
      links={[
        { href: "/tasks", label: t("all") },
        { href: "/", label: "Overview" },
      ]}
    />
  );
}
