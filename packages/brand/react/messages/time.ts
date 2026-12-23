/** The words of Timeline, LocalTime, SpanLanes and JobTimeline: LocaleProvider's
 * messages.time. A function receives what it must place in the sentence, so a
 * translation can reorder or pluralise it. */
export interface TimeMessages {
  /** Day headings for today and yesterday; older days are dates. */
  today: string;
  yesterday: string;
  /** Week and month headings for the period that holds now; other weeks are "Week of" their Monday, other months their name. */
  thisWeek: string;
  thisMonth: string;
  weekOf: (monday: string) => string;
  /** Between a span's start and its end. */
  rangeTo: string;
  /** A time that cannot be read. */
  unknownTime: string;
  /** An event's action menu's accessible name. */
  eventActions: string;
  /** A folded event body's summary. */
  readDetails: string;
  /** A machine event's attribution when it names no source. */
  machineGenerated: string;
  /** A timeline with no events. */
  noEvents: string;
  /** Above the events, given the zone their times are in. */
  timesIn: (zone: string) => string;
  /** SpanLanes with nothing to draw. */
  noIntervals: string;
  /** A lane's interval list's accessible name, given the lane's name. */
  laneIntervals: (lane: string) => string;
  /** A hold interval's name when it has no label. */
  onHold: string;
  /** One interval's accessible name, given its name and its start and end timecodes. */
  interval: (name: string, from: string, to: string) => string;
  /** The playhead's accessible name, given its timecode. */
  playhead: (time: string) => string;
  /** The key under lanes that have hold intervals. */
  holdKey: string;
  /** The accessible name of the events marked on SpanLanes' ruler. */
  rulerEvents: string;
  /** One marked event, given what happened and its timecode. */
  eventAt: (event: string, at: string) => string;
  /** JobTimeline's three column headings. */
  job: string;
  when: string;
  doneBy: string;
  /** A job's state words, beside its end date; late is also written in the gap itself. */
  late: string;
  jobDone: string;
  /** A job with neither date, with no end, and with no start. */
  noDates: string;
  noEndDate: string;
  noStartDate: string;
  /** A job's bar as a sentence, given its dates and its work done as a formatted percentage. */
  jobBar: (from: string, to: string, done: string) => string;
}

export const TIME_MESSAGES: TimeMessages = {
  today: 'Today',
  yesterday: 'Yesterday',
  thisWeek: 'This week',
  thisMonth: 'This month',
  weekOf: monday => `Week of ${monday}`,
  rangeTo: 'to',
  unknownTime: 'Unknown time',
  eventActions: 'Event actions',
  readDetails: 'Read details',
  machineGenerated: 'Machine generated',
  noEvents: 'No events yet.',
  timesIn: zone => `Times in ${zone}`,
  noIntervals: 'No recorded intervals yet.',
  laneIntervals: lane => `${lane}, recorded intervals`,
  onHold: 'On hold',
  interval: (name, from, to) => `${name}, ${from} to ${to}`,
  playhead: time => `Playhead ${time}`,
  holdKey: 'Hatched intervals: on hold',
  rulerEvents: 'Events on the recording',
  eventAt: (event, at) => `${event} at ${at}`,
  job: 'Job',
  when: 'When',
  doneBy: 'Done by',
  late: 'Late',
  jobDone: 'Done',
  noDates: 'No dates yet',
  noEndDate: 'No end date',
  noStartDate: 'No start date',
  jobBar: (from, to, done) => `${from} to ${to}, ${done} done`,
};
