import { RecordLoading } from "@/components/record/parts";
import { RecordLayoutColumns } from "@/components/record/layout-loading";

// The opportunity and the lead load in the same shape (components/record).
export default function DealLoading() {
  return <RecordLoading back={82} actions={[107, 118, 121, 54, 46]} subtitle={[117, 250]} factWidths={[103, 99, 88, 48, 119]} chips={[170, 180, 98]} journey hints={[false, true, true, true, true]} wrapLabels={[2]} columns={<RecordLayoutColumns object="deal" />} />;
}
