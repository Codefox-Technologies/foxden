import { RecordLoading } from "@/components/record/parts";

/** The task's page while it loads (components/record): no stage journey, the record chip, four tiles. */
export default function TaskLoading() {
  return <RecordLoading back={32} face="square" actions={[110, 54, 46]} nameLines={2} subtitle={[67, 4, 150]} factWidths={[103, 94]} chips={[270]} tiles={4} work={[1]} side={[6]} />;
}
