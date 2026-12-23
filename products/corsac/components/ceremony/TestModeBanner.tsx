import { TEST_MODE_NOTICE } from "@/lib/legal";
import { Alert, Banner } from "@/packages/brand/react/Notice";

/** Shown on every state of a test-mode ceremony, terminal screens included. */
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
