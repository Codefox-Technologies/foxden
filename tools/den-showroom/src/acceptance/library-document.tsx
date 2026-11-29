/** The imported objection report, with neutral version marks and route-safe anchors. */
import { Person } from '@brand/react/Avatar';
import { Button, Card, Chip, IconButton } from '@brand/react/controls';
import { CardBody, CardFooter, CardHeader } from '@brand/react/Card';
import { FactsStrip } from '@brand/react/FactsStrip';
import { PageHeader } from '@brand/react/feedback';
import { HeadBand, ScopeLine } from '@brand/react/Frame';
import { Icon } from '@brand/react/icons';
import { MachineLine } from '@brand/react/MachineLine';
import { AnchorNav } from '@brand/react/Navigation';
import { TimeAxis } from '@brand/react/Now';
import { ReadingColumn, Prose } from '@brand/react/Reading';
import { Table, THead, TBody, Tr, Th, Td } from '@brand/react/Table';
import { toast } from '@brand/react/Toaster';
import data from './part-two-data.json';
import { LibraryGaps } from './gaps';

const versions = data.versions as [number, string, string, string][];
const preview = (action: string) => toast(`${action} is outside this acceptance preview.`);
export function LibraryDocument() {
  return <>
    <HeadBand composition="record"><PageHeader title="Running Objections" description="What prospects push back on, and what they keep asking for" actions={<>
      <IconButton aria-label="Add to favourites" title="Add to favourites" onClick={() => preview('Add to favourites')}><Icon name="star" /></IconButton><Button onClick={() => preview('Export to PDF')}><Icon name="file-down" />Export to PDF</Button><Button onClick={() => preview('Share')}><Icon name="share-2" />Share</Button><Button onClick={() => preview('Add to a room')}><Icon name="briefcase" />Add to a room</Button><IconButton variant="secondary" aria-label="More for this page" title="Move, or put in the trash" onClick={() => preview('More for this page')}><Icon name="ellipsis" /></IconButton>
    </>} /><FactsStrip items={[{ label: 'Space', value: 'Sales', sub: 'in Running objections' }, { label: 'Version', value: '5 of 5' }, { label: 'Edited by', value: <Person name="Jordan Reyes" size="xs" />, sub: '30 Oct 15:11' }, { label: 'As of', value: 'Mon 2 Nov 11:35' }]} /></HeadBand>
    <div className="acceptance-library-document">
      <Card><CardHeader glyph={<Icon name="history" />} title="Versions" count={5} aside="each a saved state that cannot change; any two compare" /><CardBody>
        <TimeAxis label="Versions by date" span={{ start: Date.parse('2026-09-21'), end: Date.parse('2026-11-09') }} now={Date.parse('2026-11-02T11:35:00Z')} nowLabel="now · Mon 2 Nov 11:35" settle lanes={[{ id: 'versions', name: 'Versions', detail: 'imported from git', marks: [...versions].reverse().map(([number, date, at]) => ({ at: Date.parse(`${date}:00${date.startsWith('2026-10-30') || date.startsWith('2026-10-27') ? 'Z' : '+01:00'}`), label: String(number), note: at.replace(/ \d\d:\d\d$/, ''), fill: 'grey' })) }]} />
      </CardBody></Card>
      <ReadingColumn aside={<>
        <AnchorNav updateHistory={false} items={[{ id: 'evidence', label: 'What the evidence says' }, { id: 'versions', label: 'History' }]} />
        <Card id="versions"><CardHeader title="History" subtitle="5 versions, newest first" ruled /><Table caption="Saved versions" stack><THead><Tr><Th>Version</Th><Th>What changed, who and when</Th><Th>Actions</Th></Tr></THead><TBody>{versions.map(([number, , at, note]) => <Tr key={number}><Td>{number}{number === 5 && <Chip size="sm">Latest</Chip>}</Td><Td><ScopeLine scope={note}><Person name="Jordan Reyes" size="xs" /> · {at} · Import</ScopeLine></Td><Td>{number > 1 && <Button size="sm" variant="ghost" aria-label={`Changes in version ${number}`} onClick={() => preview(`Changes in version ${number}`)}>Changes</Button>}</Td></Tr>)}</TBody></Table><CardFooter actions={<Button size="sm" onClick={() => preview('Compare versions')}>Compare</Button>}>Compare any two from the full history</CardFooter></Card>
      </>}>
        <Card><CardBody reading><MachineLine by="Written by the objection-tracker skill">updated 30 Oct 2026 14:04 UTC · every count is a count of entries below</MachineLine><Prose>
          <p>Quotes marked <i>(summary)</i> come from a meeting or call summary, not the words as spoken.</p>
          <h2 id="evidence">What the evidence says</h2>
          <p>From 3 August to 30 October, 26 companies gave us 44 recorded objections or requests. 15 come from Arctic meeting transcripts, 21 from Fennec call transcripts and 8 from lead notes and disqualify reasons. 41 of the 44 are the prospect's own words. The other three are summaries and are marked as such.</p>
          <p><b>This week the most common answers were "happy with what we have" and "not now", not "we build in-house".</b> Four companies said each. Only one new company, Fabrikam Interiors, said it builds its own: "Our developers are writing something for this in-house." In-house is still the largest theme overall, at 9 companies.</p>
          <p><b>"Happy with what we have" grew by three, to 7 companies.</b> Most were short cold calls. Northwind Glazing: "we have this covered for now." Contoso Packaging: "the tool we use already gives us those reports."</p>
        </Prose></CardBody><CardFooter>Version 5 · edited by Jordan Reyes, 30 Oct 15:11</CardFooter></Card>
      </ReadingColumn>
      <LibraryGaps gaps={[
        ['Td', 'clamps a whole cell, so a version\'s note cannot stop at two lines above the byline that shares its cell (.cell-2 .reason).'],
      ]} />
    </div>
  </>;
}
