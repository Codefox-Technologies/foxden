import type { ReactNode } from "react";
import { ReviewDialog } from "@/components/review/ReviewDialog";

export default function ReviewLayout({ children }: { children: ReactNode }) {
  return <ReviewDialog>{children}</ReviewDialog>;
}
