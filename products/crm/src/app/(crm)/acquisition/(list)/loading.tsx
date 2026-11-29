import { ListSkeleton } from "@/components/list-skeleton";

// The page's own shape in the view the URL asks for (Corwin): the
// heading with its one button, the bar with the filter and the view switch,
// the five queue tabs, the results line, then the table or the cards.
export default function AcquisitionLoading() {
  return (
    <ListSkeleton
      head={[237, 385]}
      actions={[145]}
      views={["table", "cards"]}
      viewSwitch={123}
      tabs={[81, 127, 138, 92, 136]}
      results={[327, 271]}
      table={{ columns: 7, row: 58 }}
      card={224}
    />
  );
}
