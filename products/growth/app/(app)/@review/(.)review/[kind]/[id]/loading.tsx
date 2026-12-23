import { ReviewLoading } from "@/components/review/ReviewLoading";
import { waitingWords } from "@/lib/outward/words";
import "@/components/review/review.css";

export default function ReviewOpening() {
  return <ReviewLoading heading={waitingWords(true)} />;
}
