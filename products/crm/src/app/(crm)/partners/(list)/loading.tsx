import { ListSkeleton } from "@/components/list-skeleton";

// The page's own shape in the view the URL asks for (Corwin): the
// heading with its buttons, the bar with the filter and the view switch, four
// tabs, the results line, then the table or the cards.
export default function PartnersLoading() {
  return (
    <ListSkeleton
      head={[96, 113]}
      actions={[109, -95, -98, 181]}
      views={["table", "cards"]}
      viewSwitch={123}
      tabs={[118, 81, 96, 83]}
      results={[130]}
      table={{ columns: 10, row: 58 }}
      card={319}
    />
  );
}
