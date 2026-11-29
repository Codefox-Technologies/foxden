import { RecordNotFound } from "@/components/route-states";

/**
 * This is the record a partner asks about by name, weeks later, having been
 * sent the link — and the one that stops being a partnership lead the moment it
 * converts. "That page does not exist" was the wrong answer to "where did my
 * introduction go", because the introduction is usually fine and is now an
 * opportunity.
 *
 * Scoped to `[id]`, so the module guard in `partner-leads/layout.tsx` keeps
 * answering with the app-wide 404.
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
