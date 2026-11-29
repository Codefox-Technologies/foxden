import { ListSkeleton } from "@/components/list-skeleton";

// The page's own shape in the view the URL asks for (Corwin): the
// heading with its buttons, the bar with the filter and the view switch, three
// tabs, the results line, then the table, the cards or the board.
export default function ContactsLoading() {
  return (
    <ListSkeleton
      head={[104, 189]}
      actions={[109, -95, -98, 107]}
      views={["table", "cards", "board", "calendar"]}
      viewSwitch={261}
      tabs={[125, 210, 99]}
      results={[137, 314]}
      table={{ columns: 7, row: 58 }}
      card={270}
      board={{ columns: 6, card: 224 }}
    />
  );
}
