import { LayoutTemplate } from "lucide-react";
import { LinkButton } from "@/components/ui";

/**
 * "Edit layout" on every record page (Corwin: "a manager needs an edit
 * button on the page"): the page in edit mode where it is read, for the
 * person, or for the team when an admin picks Everyone. Gone while editing,
 * where the bar's Done and Cancel take its place. On a phone only the icon.
 */
export function EditLayoutButton({ href, editing }: { href: string; editing: boolean }) {
  if (editing) return null;
  return (
    <LinkButton href={`${href}?customise=1`} variant="ghost" scroll={false} aria-label="Edit layout" title="Edit this page's layout" data-edit-layout="">
      <LayoutTemplate className="size-4" aria-hidden />
      <span className="max-sm:hidden">Edit layout</span>
    </LinkButton>
  );
}
