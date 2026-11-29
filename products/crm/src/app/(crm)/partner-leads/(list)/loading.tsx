import { ListSkeleton } from "@/components/list-skeleton";

// The page's own shape in the view the URL asks for (Corwin): the
// heading with its buttons, the bar with the filter and the view switch, six
// tabs, the results line, then the table or the cards. (It used to reserve a
// status breakdown and a conversion tile the page no longer draws.)
export default function PartnerLeadsLoading() {
  return (
    <ListSkeleton
      head={[201, 182]}
      actions={[109, -95, -98, 181]}
      views={["table", "cards"]}
      viewSwitch={123}
      tabs={[94, 70, 110, 111, 121, 64]}
      results={[239, 268]}
      table={{ columns: 7, row: 58 }}
      card={224}
    />
  );
}
