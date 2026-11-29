import { RecordLoading } from "@/components/record/parts";

/**
 * The partnership lead while it loads, in a record page's shape rather than
 * the suite's generic detail page: the header with its stage journey, the
 * four tiles, then the two columns (components/record).
 */
export default function Loading() {
  return <RecordLoading back={105} actions={[121, 54, 163, 46]} subtitle={[130, 98]} factWidths={[103, 43, 91]} chips={[205]} journey={{ steps: 3, metas: 3, primary: false }} tiles={4} work={[3]} side={[6]} />;
}
