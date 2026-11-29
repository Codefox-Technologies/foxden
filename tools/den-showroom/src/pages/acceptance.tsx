import { Page, Section } from '../kit';
import { Table, THead, TBody, Tr, Th, Td } from '@brand/react/Table';
import { Link } from '@brand/react/Link';
import { Alert } from '@brand/react/Notice';
import { ACCEPTANCE_SCREENS } from '../acceptance/screens';
import { LibraryGaps } from '../acceptance/gaps';
import { labUrl } from '../products';

export function AcceptancePage() {
  return <Page title="Acceptance" lede="Sixteen lab screens rebuilt from den library parts. Each opens alone, wearing its product. The original stays beside it for comparison.">
    <Section title="Reference rebuilds" lede="Each rebuilt page ends with its own library gaps: the parts it could not draw from the library as it stands. Layout and size differences remain visible for review.">
      <Table caption="Acceptance screens" stack><THead><Tr><Th>Screen</Th><Th>Rebuild</Th><Th>Lab original</Th></Tr></THead><TBody>
        {ACCEPTANCE_SCREENS.map(screen => <Tr key={screen.slug}><Td>{screen.title}</Td><Td><Link href={`#/acceptance/${screen.slug}`}>Open rebuild</Link></Td><Td><Link href={labUrl(screen.slug)} external>Open original</Link></Td></Tr>)}
      </TBody></Table>
    </Section>
    <Section title="Shared shell gaps" lede="Every rebuild wears the same shell, so its gaps are listed once, here.">
      <LibraryGaps title="Shared shell gaps" gaps={[
        ['Rail', 'has no footer action row or machine callout (.side-foot .nav-item, .side-cta), so ghost Buttons and a MachineLine fill its footer.'],
        ['Rail', 'gives its account block no theme action (.me .acts).'],
        ['Lockup with byline', 'is not a library part (.lockup .byline): the rail stacks the shipped lockup and byline images.'],
      ]} />
    </Section>
    <Section title="Reading the comparison">
      <Alert tone="plain" size="sm" live="off">The snapshots retain the lab's recorded names, values and times. Local searches, selection and filters work on those records. Actions that need a product server identify themselves as previews. These pages add no component styling.</Alert>
    </Section>
  </Page>;
}
