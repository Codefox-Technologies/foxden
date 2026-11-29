import { Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { formStatusIcon, formStatusLabel, formStatusTone } from "@/lib/forms/status-tone";

/** A form's status as the suite draws one: a word, its icon and its tone. "Published v3" when the version is known. */
export function FormStatus({ status, version, size = "sm" }: { status: string; version?: number | null; size?: "default" | "sm" }) {
  return (
    <Chip tone={formStatusTone(status)} size={size} icon={<Icon name={formStatusIcon(status)} size={size === "sm" ? 12 : 14} />}>
      {formStatusLabel(status)}{status === "published" && version ? ` v${version}` : ""}
    </Chip>
  );
}
