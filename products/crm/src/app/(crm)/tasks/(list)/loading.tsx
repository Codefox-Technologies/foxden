import { ListSkeleton } from "@/components/list-skeleton";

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
