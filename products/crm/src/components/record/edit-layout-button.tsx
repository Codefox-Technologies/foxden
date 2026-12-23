import { LayoutTemplate } from "lucide-react";
import { LinkButton } from "@/components/ui";

export function EditLayoutButton({ href, editing }: { href: string; editing: boolean }) {
  if (editing) return null;
  return (
    <LinkButton href={`${href}?customise=1`} variant="ghost" scroll={false} aria-label="Edit layout" title="Edit this page's layout" data-edit-layout="">
      <LayoutTemplate className="size-4" aria-hidden />
      <span className="max-sm:hidden">Edit layout</span>
    </LinkButton>
  );
}
