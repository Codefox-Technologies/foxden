import { Face } from "@/packages/brand/react/Marks";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import type { NetworkId } from "@/lib/social/networks/types";

/** Decorative: the words beside it name the account. */
export function AccountFace({ network, networkName, name, whose, logo, size = "row" }: {
  network: NetworkId;
  /** Another network's own name as the account gives it ("WhatsApp Channel"), for its logo. */
  networkName?: string;
  name: string;
  whose: "company" | "mine" | "someone";
  /** The person's photo, for their own account (the company's logo is not drawn: the network leads). */
  logo?: string | null;
  size?: "row" | "rail";
}) {
  return (
    <span className="growth-account-face" data-size={size} aria-hidden="true">
      <NetworkMark channel={network} size="lg" named={networkName} />
      {whose === "company" || !logo ? null : (
        <span className="growth-account-face-who">
          <Face name={name.replace(/^@/, "")} kind="person" logo={logo} size="rail" />
        </span>
      )}
    </span>
  );
}
