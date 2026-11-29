import { RecordLoading } from "@/components/record/parts";
import { RecordLayoutColumns } from "@/components/record/layout-loading";

/** The company page while it loads (components/record): its mark, no stage journey, a line of channels. */
export default function CompanyLoading() {
  return <RecordLoading back={66} face="square" actions={[121, 54, 46]} subtitle={[82, 63]} factWidths={[99, 91]} hints={[true, true, true, true, false]} columns={<RecordLayoutColumns object="company" />} />;
}
