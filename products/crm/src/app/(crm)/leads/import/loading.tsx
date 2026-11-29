import { ImportPageSkeleton } from "@/components/list-skeleton";

// A segment's loading.tsx covers every nested route without one of its own, so
// without this the leads LIST skeleton flashed over a one-card upload form.
// This is the importer's own shape (Corwin): the way back, the heading,
// the steps, the upload card.
export default function LeadsImportLoading() {
  return <ImportPageSkeleton back={54} title={255} steps={[120, 92]} />;
}
