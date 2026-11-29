import { RecordLoading } from "@/components/record/parts";

/** The prospect's page while it loads (components/record): no actions, the owner line, five tiles. */
export default function ProspectLoading() {
  return <RecordLoading back={65} face="square" actions={[]} work={[5, 6]} side={[5, 2]} />;
}
