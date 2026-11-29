import { ListSkeleton } from "@/components/list-skeleton";

// The page's own shape in the view the URL asks for (Corwin): the
// heading with its buttons, the bar with the filter and the view switch, three
// tabs, the results line, then the table, the cards or the board.
export default function CompaniesLoading() {
  return (
    <ListSkeleton
      head={[127, 88]}
      actions={[109, -95, -98, 137]}
      views={["table", "cards", "board", "calendar"]}
      viewSwitch={261}
      tabs={[148, 213, 134]}
      results={[158, 308]}
      table={{ columns: 6, row: 58 }}
      card={190}
      board={{ columns: 6, card: 215 }}
    />
  );
}
