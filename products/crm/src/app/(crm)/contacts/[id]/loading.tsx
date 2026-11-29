import { RecordLoading } from "@/components/record/parts";
import { RecordLayoutColumns } from "@/components/record/layout-loading";

/**
 * The person's page while it loads (components/record): no stage journey, the
 * facts line with the owner of their opportunity on it (the Contacts list is
 * the people with one), and the contact chips.
 */
export default function ContactLoading() {
  return <RecordLoading back={51} actions={[86, 121, 54, 46]} subtitle={[122, 13, 140]} factWidths={[84, 127, 91]} chips={[172, 186, 98]} hints={[true, false, true, true, false]} columns={<RecordLayoutColumns object="contact" />} />;
}
