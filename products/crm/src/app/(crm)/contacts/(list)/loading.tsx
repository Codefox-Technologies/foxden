import { ListSkeleton } from "@/components/list-skeleton";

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
