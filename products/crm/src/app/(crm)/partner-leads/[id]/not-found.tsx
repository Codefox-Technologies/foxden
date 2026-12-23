import { RecordNotFound } from "@/components/route-states";

/**
 * A dead link here is usually a conversion, so this says where the introduction went. Scoped to `[id]`, so
 * the module guard in `partner-leads/layout.tsx` keeps answering with the app-wide 404.
 */
export default function PartnerLeadNotFound() {
  return (
    <RecordNotFound
      title="No such partnership lead"
      hint="It was deleted, or it has been converted: a converted introduction is an opportunity, and the partner it came from still carries it."
      links={[
        { href: "/partner-leads", label: "All partnership leads" },
        { href: "/partners", label: "Partners" },
      ]}
    />
  );
}
