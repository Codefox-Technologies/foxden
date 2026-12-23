import bylineDark from "@brand/assets/lockups/byline-dark.svg?url";
import bylineLight from "@brand/assets/lockups/byline.svg?url";
import { markUrl, PRODUCTS } from "../products";
import { Page, Section } from "../kit";
import { Swatch } from "../vars";
import type { PageProps } from "./index";

/** Each product's story, from the den canon. */
const STORY: Record<string, string> = {
  fennec: "The fennec hunts at night: the Sahara under an indigo sky, deepened from electric to sapphire-violet.",
  corsac: "The steppe fox of Central Asia. Lapis lazuli is the Silk Road's stone and the blue of signing ink.",
  pampas: "The red earth and fired clay of the Argentine pampas, the lockup's own terracotta.",
  recall: "Glacier water and the aurora over the sea ice: cold, and not a blue app. A white fox, so its head stays mostly ice, with teal in the notches.",
  communications: "The Andean fox of Patagonia and its calafate berry: the colour its head already wore.",
  cape: "The cape fox, out at dusk in the grey-green scrub of the Karoo: the den's quietest green, for the voice on the line.",
  library: "Vulpes, the fox of the fables, reading: the wine of leather bindings. The reader, with gilt glasses over a claret hardback.",
  growth: "The swift fox of the short-grass prairie, the quickest of the den, swept back with a chevron on its brow: the emerald of new growth.",
  sechura: "The Sechura fox, the small desert fox of the coast of Peru and Ecuador, in violet.",
};

export function IdentityPage({ product }: PageProps) {
  return (
    <Page
      title="Identity"
      lede="The products, with their fox heads, colours and wordmarks on light and dark backgrounds. Each card shows its own product, whichever one is selected above."
    >
      <Section title="The foxes and their colours">
        <div className="sr-identity">
          {PRODUCTS.map((p) => (
            <article key={p.id} data-product={p.id} className="fx-card sr-identity-card" aria-current={p.id === product.id ? "true" : undefined}>
              <header className="sr-identity-head">
                <img src={markUrl(p.fox, "head", true)} alt="" width={56} height={56} />
                <div>
                  <h3 className="fx-card-title" style={{ margin: 0 }}>
                    {p.name} {p.descriptor}
                  </h3>
                  <p className="fx-hint" style={{ margin: 0 }}>
                    {p.colour}
                  </p>
                </div>
              </header>
              <p className="sr-story">{STORY[p.id]}</p>
              <div className="sr-lockup sr-on-rail">
                <span className="fx-rail-lockup">
                  <img src={markUrl(p.fox, "on-dark", true)} alt={`${p.name} ${p.descriptor}`} />
                  <img className="fx-rail-byline" src={bylineDark} alt="by Codefox" />
                </span>
              </div>
              <div className="sr-lockup sr-on-paper">
                <span className="fx-rail-lockup">
                  <img src={markUrl(p.fox, "on-light", true)} alt={`${p.name} ${p.descriptor}`} />
                  <img className="fx-rail-byline" src={bylineLight} alt="by Codefox" />
                </span>
              </div>
              <div className="sr-swatches">
                <Swatch token="--brand-v9-accent" label="Accent" />
                <Swatch token="--brand-v9-rail" label="Rail" />
                <Swatch token="--brand-v9-rail-mark" label="Light tint" />
                <Swatch token="--brand-v9-accent-deep" label="Deep" />
              </div>
            </article>
          ))}
        </div>
      </Section>
    </Page>
  );
}
