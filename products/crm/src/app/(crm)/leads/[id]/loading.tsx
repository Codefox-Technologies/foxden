import { RecordLoading } from "@/components/record/parts";
import { RecordLayoutColumns } from "@/components/record/layout-loading";

export default function Loading() {
  return <RecordLoading back={34} subtitle={[152, 13, 170, 106]} factWidths={[103, 41, 106]} chips={[190, 186, 98]} journey hints={[false, true, false, false, true]} columns={<RecordLayoutColumns object="lead" />} />;
}
