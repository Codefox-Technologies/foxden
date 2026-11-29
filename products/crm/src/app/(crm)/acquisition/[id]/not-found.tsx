import { RecordNotFound } from "@/components/route-states";

/**
 * The prospect page throws `notFound()` for two different things — no such row,
 * and a row a member does not own — and deliberately does not distinguish them
 * (`page.tsx`: a redirect would confirm the prospect exists). This copy holds
 * that line. It names no owner, does not say the id is real, and says only what
 * is true of both cases: there is nothing at that address for you. A status is
 * never a cause — `getProspectDetail` reads a dismissed or converted prospect
 * like any other, and the page draws it.
 *
 * Scoped to `[id]` rather than to `acquisition/`, because the module guard in
 * `acquisition/layout.tsx` throws the same `notFound()` when the module is off,
 * and "no such prospect" would be a lie about a whole feature.
 */
export default function ProspectNotFound() {
  return (
    <RecordNotFound
      title="No such prospect"
      hint="There is nothing at that address in your queue. If someone sent you this link, the prospect may be in their queue rather than yours."
      links={[
        { href: "/acquisition", label: "The queue" },
        { href: "/", label: "Overview" },
      ]}
    />
  );
}
