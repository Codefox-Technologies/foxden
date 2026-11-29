import { ImportPageSkeleton } from "@/components/list-skeleton";

// See leads/import/loading.tsx: the importer's own shape, not the list's.
export default function CompaniesImportLoading() {
  return <ImportPageSkeleton back={86} title={300} steps={[52, 134, 98, 92]} />;
}
