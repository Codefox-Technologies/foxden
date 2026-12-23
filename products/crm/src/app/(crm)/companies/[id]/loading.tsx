import { RecordLoading } from "@/components/record/parts";
import { RecordLayoutColumns } from "@/components/record/layout-loading";

export default function CompanyLoading() {
  return <RecordLoading back={66} face="square" actions={[121, 54, 46]} subtitle={[82, 63]} factWidths={[99, 91]} hints={[true, true, true, true, false]} columns={<RecordLayoutColumns object="company" />} />;
}
