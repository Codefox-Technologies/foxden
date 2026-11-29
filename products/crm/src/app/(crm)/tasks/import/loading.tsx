import { ImportPageSkeleton } from "@/components/list-skeleton";

// See leads/import/loading.tsx: the importer's own shape, not the list's.
export default function TasksImportLoading() {
  return <ImportPageSkeleton back={52} title={240} steps={[52, 134, 98, 92]} />;
}
