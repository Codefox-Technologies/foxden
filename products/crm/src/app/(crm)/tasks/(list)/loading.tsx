import { ListSkeleton } from "@/components/list-skeleton";

// The page's own shape in the view the URL asks for (Corwin): the
// heading with Views, Export and New task, the bar with the filter and the
// view switch, the seven tabs, the results line, then the table or the cards.
export default function TasksLoading() {
  return (
    <ListSkeleton
      head={[62, 114]}
      actions={[109, -95, 107]}
      views={["table", "cards", "calendar"]}
      viewSwitch={201}
      tabs={[83, 98, 81, 109, 92, 82, 116]}
      results={[158]}
      table={{ columns: 5, row: 58 }}
      card={176}
    />
  );
}
