import { ScoreScale } from "@brand/react/ScoreScale";
import { InUse, Page, Section, Specimen } from "../kit";
import type { PageProps } from "./index";

/**
 * Scores and ratings: a customer's answer to "how likely are you to recommend us" or "how happy are you", as a row of
 * numbered tiles over native radios, on the page an email's number opens.
 */
export function ScoresKitPage(_: PageProps) {
  return <Page title="Scores and ratings" lede="A score a customer gives, from 0 to 10 or 1 to 5: one row of equal tiles that reads as a scale, not a form, with the end words under the ends. Native radios underneath: one tab stop, the arrows move and choose, and a plain form posts the number.">
    <InUse>
      <Section title="An answer page" lede="The number the email's link chose is already chosen; nothing is kept until the customer presses Send. On a phone, eleven tiles fold into two even rows of six and five, never one stray tile.">
        <Specimen caption="Likely to recommend, 9 chosen">
          <form onSubmit={(e) => e.preventDefault()} style={{ maxWidth: 440 }}>
            <ScoreScale name="score" legend="How likely are you to recommend Northwind Outdoor to a friend or colleague?" min={0} max={10} defaultValue={9} lowLabel="Not at all likely" highLabel="Extremely likely" hint="0 means not at all likely; 10 means extremely likely." required />
          </form>
        </Specimen>
      </Section>
    </InUse>
    <Section title="ScoreScale" lede="Two to eleven choices. Under 420 pixels a scale of more than six folds into two rows; a scale of five stays one row.">
      <div className="sr-grid">
        <Specimen caption="A rating, 1 to 5, nothing chosen">
          <ScoreScale name="rating" legend="How happy are you with your delivery?" min={1} max={5} lowLabel="Very unhappy" highLabel="Very happy" hint="1 means very unhappy; 5 means very happy." />
        </Specimen>
        <Specimen caption="A preview: every choice off">
          <ScoreScale name="preview" legend="Your score" min={0} max={10} defaultValue={3} lowLabel="Not at all likely" highLabel="Extremely likely" disabled />
        </Specimen>
      </div>
    </Section>
  </Page>;
}
