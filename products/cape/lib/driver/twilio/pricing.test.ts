import { describe, expect, it } from "vitest";
import { priceListEntries, twilioTerminationPrices } from "./pricing";

/**
 * 0081: Twilio's price list, read entry by entry (`GET /v2/Voice/Countries/{ISO}`), so a call is priced at the entry its own
 * number matches — not at the dearest prefix of its country (a UK mobile was reserved at a premium prefix's 1.0479/min).
 * The shape is the library's (camelCase) or the API's own (snake_case); `ALL` origination is "from any origin".
 */
const GB = [
  { origination_prefixes: ["ALL"], destination_prefixes: ["44"], base_price: "0.0140", current_price: "0.0140", friendly_name: "Programmable Outbound Minute - United Kingdom" },
  { origination_prefixes: ["ALL"], destination_prefixes: ["447", "4475"], base_price: "0.0400", current_price: "0.0400", friendly_name: "Programmable Outbound Minute - United Kingdom - Mobile" },
  { origination_prefixes: ["ALL"], destination_prefixes: ["4490", "4491"], base_price: "1.0479", current_price: "1.0479", friendly_name: "Programmable Outbound Minute - United Kingdom - Premium" },
];

describe("Twilio's price list (0081)", () => {
  it("keeps every entry: its destination prefixes, any-origin as none, its price and name", () => {
    expect(priceListEntries(GB)).toEqual([
      { destinationPrefixes: ["44"], originationPrefixes: [], usdPerMin: 0.014, friendlyName: "Programmable Outbound Minute - United Kingdom" },
      { destinationPrefixes: ["447", "4475"], originationPrefixes: [], usdPerMin: 0.04, friendlyName: "Programmable Outbound Minute - United Kingdom - Mobile" },
      { destinationPrefixes: ["4490", "4491"], originationPrefixes: [], usdPerMin: 1.0479, friendlyName: "Programmable Outbound Minute - United Kingdom - Premium" },
    ]);
  });

  it("reads the library's camelCase too, keeps a line's own origination prefixes, and drops what is not a price or a prefix", () => {
    expect(priceListEntries([
      { originationPrefixes: ["2787", "2710"], destinationPrefixes: ["2782"], currentPrice: 0.0499, friendlyName: "South Africa - Mobile - From Twilio-za" },
      { originationPrefixes: ["ALL"], destinationPrefixes: ["27"], currentPrice: "free", friendlyName: "no price" },
      { originationPrefixes: ["ALL"], destinationPrefixes: ["+27", ""], currentPrice: 0.3, friendlyName: "no prefix" },
    ])).toEqual([{ destinationPrefixes: ["2782"], originationPrefixes: ["2787", "2710"], usdPerMin: 0.0499, friendlyName: "South Africa - Mobile - From Twilio-za" }]);
  });

  it("reads one country from the Pricing API, and none in another currency", async () => {
    const asked: string[] = [];
    const client = (unit: string) => ({ pricing: { v2: { voice: { countries: (iso: string) => ({ fetch: async () => {
      asked.push(iso); return { priceUnit: unit, outboundPrefixPrices: GB };
    } }) } } } }) as never;
    const list = await twilioTerminationPrices(client("USD"))("GB");
    expect(list).toMatchObject({ sourceUrl: "https://pricing.twilio.com/v2/Voice/Countries/GB" });
    expect(list!.entries).toHaveLength(3);
    expect(await twilioTerminationPrices(client("EUR"))("GB")).toBeNull();
    expect(asked).toEqual(["GB", "GB"]);
  });
});
