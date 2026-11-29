import { TEST_MODE_NOTICE } from "@/lib/legal";
import { Alert, Banner } from "@/packages/brand/react/Notice";

/**
 * The §8 watermark on a test-mode ceremony: a quiet, persistent notice on
 * every state (waiting, active, and every terminal screen). The warning tone,
 * a word and its icon — deliberate, not an alarm. Above the document it is a
 * page-wide `Banner`; inside a screen card, an `Alert` the card's width.
 */
export default function TestModeBanner({ banner = false }: { banner?: boolean }) {
  return banner ? (
    <Banner tone="warning" live="off" role="note">
      {TEST_MODE_NOTICE}
    </Banner>
  ) : (
    <Alert tone="warning" size="sm" live="off" role="note">
      {TEST_MODE_NOTICE}
    </Alert>
  );
}
