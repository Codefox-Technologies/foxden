/**
 * The English words a spelling pass must never rewrite: function words, the
 * most frequent verbs and nouns, and the meeting-room vocabulary a roster or
 * a transcript is full of. Two consumers:
 *
 * - the glossary's fuzzy pass (lib/glossary.ts) never replaces a word on this
 *   list, however well it sounds like a term ("Marc" never rewires "mark"), and
 * - the per-meeting auto term list (lib/meeting-terms.ts) rejects candidate
 *   names whose every word is a common word (roster junk like "Recording" or
 *   an attendee the calendar calls "All Hands").
 *
 * Membership is a judgment call with one rule: when a word could be either a
 * word or a name, it is a word here. A missed correction costs one misspelled
 * name in one view; a false replacement corrupts the notes an org stores.
 */

const WORDS = `
a about above across after again against all almost along already also although always among
an and another any anyone anything are around as at
back bad be because been before being below best better between big both but by
call came can cannot come could
day did do does doing done down during
each either else enough even ever every
few first for from further
get gets getting give given go goes going good got great
guy guys
had has have having he her here hers herself him himself his how
i if in into is it its itself
just
keep kept know known knows
last least less let like little long lot made make makes making man many may me mean means
meeting might mind more most much must my myself
name need needs new next no nor not now
number
of off often on once one only or other others our ours out over own
part per point put puts
quite
rather really right room
said same say says see seem seen sees set several she should side since so some someone
something still such
take taken takes than that the their them themselves then there these they thing things think
this those though through thus to today too took
under until up us use used uses using
very
was way we well went were what when where whether which while who whom whose why will with
within without would
yeah yes yet you your yours yourself
able across almost anyone area around aside
agenda action actions attendee attendees
notes note noting
transcript
audio video record recorded recording recorder recordings
bot robots
zoom teams skype meet google microsoft apple amazon
laptop desktop screen share sharing screen
chat message messages
email emails mail calendar invite invited invitees invitee
summary recap notes tldr topic topics decision decisions item items task tasks
team teams member members group groups
office home work works working worked
week weeks month months year years hour hours minute minutes morning afternoon evening
monday tuesday wednesday thursday friday saturday sunday
january february march april june july august september october november december
help helps helped helping
look looks looked looking
want wants wanted wanting
tell tells told telling
ask asks asked asking
talk talks talked talking
speak speaks spoke speaking
hear hears heard hearing
write writes wrote writing
read reads reading
send sends sent sending
show shows showed showing
start starts started starting
stop stops stopped stopping
end ends ended ending
join joins joined joining
leave leaves left leaving
turn turns turned turning
try tries tried trying
feel feels felt feeling
find finds found finding
think thinks thought thinking
seems seeming
done doing
makes making
mends mended mending
mark marks marked marking
bill bills billed billing
form forms formed forming
plan plans planned planning
case cases
head heads headed heading
line lines lined lining
list lists listed listing
kind kinds
type types typed typing
change changes changed changing
check checks checked checking
follow follows followed following
hold holds held holding
lead leads led leading
guide guides guided guiding
cover covers covered covering
deal deals
terms term
word words
page pages
link links linked linking
site sites website websites
file files filed filing
test tests tested testing
run runs ran running
move moves moved moving
play plays played playing
buy buys bought buying
pay pays paid paying
sale sales sell sold selling
cost costs costed costing
price prices
market markets marketing
customer customers client clients user users
product products project projects
feature features release released releasing launch launched launching
build builds built building
design designs designed designing
data database databases
code coded coding
issue issues bug bugs
story stories
review reviews reviewed reviewing
draft drafts drafted drafting
update updates updated updating
fix fixes fixed fixing
support supports supported supporting
question questions answer answers answered answering
idea ideas
goal goals target targets
budget budgets
report reports reported reporting
status statuses
risk risks risky
security privacy
policy policies process processes processed processing
system systems platform platforms server servers service services
cloud network networks
phone phones mobile
admin admins manager managers
public private internal external
free busy
high low big small large
quick quickly fast slow
early late soon later before after
here there everywhere somewhere anywhere
something anything nothing everything
weekly daily monthly quarterly biweekly sync syncs standup standups retro retros
retrospective onboarding offboarding catchup catchups kickoff kickoffs brainstorm brainstorms
roadmap strategy strategies alignment slack notion
`;

export const COMMON_WORDS: ReadonlySet<string> = new Set(
  WORDS.split("\n")
    .flatMap((line) => line.trim().split(/\s+/))
    .filter(Boolean),
);
