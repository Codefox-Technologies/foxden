/**
 * Prints the two TwiML Bins for a headless install; nothing here calls Twilio. With no argument, Bin 1 (the hangup
 * Bin): create it first, then pass its URL to print Bin 2, which each number takes as its "Primary handler fails"
 * URL.
 */
import { FALLBACK_BIN_URL, fallbackBinDocument, hangupBinDocument } from "@/lib/driver/twilio/fallback-bin";

const args = process.argv.slice(2);
const baseArg = args.find(a => a.startsWith("--base-url="))?.slice("--base-url=".length);
const hangupUrl = args.find(a => !a.startsWith("--"));
const baseUrl = baseArg ?? process.env.BASE_URL;

if (!hangupUrl) {
  console.log("Bin 1 of 2: the hangup Bin. In Twilio's console, TwiML Bins → Create, paste this, save, and copy its URL:\n");
  console.log(hangupBinDocument());
  console.log("\nThen run this same command again with that URL as its argument, for Bin 2.");
} else if (!FALLBACK_BIN_URL.test(hangupUrl)) {
  console.error(`Not a TwiML Bin URL: ${hangupUrl} (https://handler.twilio.com/twiml/EH followed by 32 hex characters)`);
  process.exit(1);
} else if (!baseUrl) {
  console.error("Set BASE_URL (this instance's public origin), or pass --base-url=https://calls.example.com");
  process.exit(1);
} else {
  console.log("Bin 2 of 2: the fallback. Create a second TwiML Bin with this, then set its URL as each number's\n" +
    "\"Primary handler fails\" URL (Phone Numbers → the number → Voice configuration):\n");
  console.log(fallbackBinDocument({ baseUrl, hangupBinUrl: hangupUrl }));
}
