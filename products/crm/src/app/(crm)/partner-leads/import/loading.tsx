import { ImportPageSkeleton } from "@/components/list-skeleton";

// See leads/import/loading.tsx: the importer's own shape, not the list's.
export default function PartnerLeadsImportLoading() {
  return <ImportPageSkeleton back={125} title={340} steps={[52, 134, 98, 92]} phoneLines={2} />;
}
