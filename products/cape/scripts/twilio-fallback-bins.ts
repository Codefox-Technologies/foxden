/**
 * The two TwiML Bins every Twilio number pointed at Cape needs as its voice fallback (OB-10, `00` §2.4): if this
 * server is down, Twilio plays an apology and takes a voicemail, which Cape imports once it is back
 * (`lib/recording/outage.ts`). The Bins live at Twilio, outside this server's failure domain, and Twilio has no API that
 * makes one. Settings → Provider → Outage message walks an admin through both and sets Bin 2 on every number ();
 * this prints the same two documents for a headless install, whose numbers then take the URL by hand.
 *
 *   npx tsx scripts/twilio-fallback-bins.ts
 *       Bin 1, the hangup Bin. Create it first: its URL goes into Bin 2.
 *   npx tsx scripts/twilio-fallback-bins.ts https://handler.twilio.com/twiml/EH…
 *       Bin 2, the fallback itself, for that hangup Bin. Set it as each number's "Primary handler fails" URL.
 *
 * BASE_URL is read from the environment (or --base-url=https://…). Nothing here calls Twilio.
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
