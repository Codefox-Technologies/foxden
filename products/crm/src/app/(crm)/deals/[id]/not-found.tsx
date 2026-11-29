import { RecordNotFound } from "@/components/route-states";

/**
 * Deal ids travel in email, in quotes and in Pulse tickets, and they outlive
 * the deal by months. Under the app-wide 404 every one of those links said
 * "that record does not exist any more" with no way back to the pipeline, which
 * is the wrong answer to the question people actually arrive with — usually
 * "where did the closed one go".
 *
 * Scoped to `[id]`, so the module guard on `deals/win-back` keeps answering
 * with the app-wide 404 rather than claiming an opportunity is missing.
 */
export default function DealNotFound() {
  return (
    <RecordNotFound
      title="No such opportunity"
      hint="It was deleted, or the link points at an id that never existed. Closed opportunities are not deleted. If you are looking for one, it is still in the list."
      links={[
        { href: "/deals", label: "All opportunities" },
        { href: "/", label: "Overview" },
      ]}
    />
  );
}
