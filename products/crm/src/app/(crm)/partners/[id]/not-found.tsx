import { RecordNotFound } from "@/components/route-states";

/**
 * A partner id under `/partner-leads` (or the reverse) is a 404 too, so this does not say the partner was
 * deleted. Scoped to `[id]`, so the module guard in `partners/layout.tsx` keeps answering with the
 * app-wide 404.
 */
export default function PartnerNotFound() {
  return (
    <RecordNotFound
      title="No such partner"
      hint="It was deleted, or the link is wrong. Partnership leads have their own list and their own ids. A lead id will not open here."
      links={[
        { href: "/partners", label: "All partners" },
        { href: "/partner-leads", label: "Partnership leads" },
      ]}
    />
  );
}
