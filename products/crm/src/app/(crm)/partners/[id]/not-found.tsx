import { RecordNotFound } from "@/components/route-states";

/**
 * Partners and partnership leads are two record types one path segment apart,
 * and a partner id pasted under `/partner-leads` (or the reverse) is a real
 * 404 that has nothing to do with the record being gone. The app-wide page let
 * that read as "the partner was deleted", which on a page people reach to
 * settle a commission is an alarming thing to say by accident.
 *
 * Scoped to `[id]`, so the module guard in `partners/layout.tsx` keeps
 * answering with the app-wide 404.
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
