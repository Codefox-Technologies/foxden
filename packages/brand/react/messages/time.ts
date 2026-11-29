/** The words of Timeline, LocalTime and SpanLanes: LocaleProvider's
 * messages.time. A function receives what it must place in the sentence, so a
 * translation can reorder or pluralise it. */
export interface TimeMessages {
  /** Day headings for today and yesterday; older days are dates. */
  today: string;
  yesterday: string;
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
}

/** The English words, exactly as the library wrote them before they moved here. */
export const TIME_MESSAGES: TimeMessages = {
  today: 'Today',
  yesterday: 'Yesterday',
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
};
