import { RecordNotFound } from "@/components/route-states";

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
