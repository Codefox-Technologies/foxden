import { ListSkeleton } from "@/components/list-skeleton";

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
