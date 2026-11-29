import { ImportPageSkeleton } from "@/components/list-skeleton";

// See leads/import/loading.tsx: the importer's own shape, not the list's.
export default function DealsImportLoading() {
  return <ImportPageSkeleton back={98} title={320} steps={[52, 134, 98, 92]} />;
}
