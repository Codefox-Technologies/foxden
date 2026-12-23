import {
  Earth, Palette, Vote, UserRoundCheck, Globe, ChartNoAxesColumn, AlignLeft, Calendar, CalendarClock, CalendarRange, CircleDot, Clock, GitBranch, Hash, Link, Link2, ListChecks, Mail, MapPin,
  Paperclip, PenLine, Percent, Phone, PoundSterling, SquareCheck, Star, Tags, Timer, Type, User, Users, UsersRound,
  ChevronDownSquare, FileText, ScanText, Sparkles, UserRoundSearch, type LucideIcon,
} from "lucide-react";

export interface Kind { type: string; icon: LucideIcon; hint: string }
export const KIND_GROUPS: Array<{ name: string; kinds: Kind[] }> = [
  { name: "Essentials", kinds: [
    { type: "status", icon: CircleDot, hint: "Labels with colours, for where work is" },
    { type: "text", icon: Type, hint: "A short line of text" },
    { type: "person", icon: User, hint: "Who owns it" },
    { type: "date", icon: Calendar, hint: "A day, like a due date" },
    { type: "select", icon: ChevronDownSquare, hint: "One option from a list" },
    { type: "number", icon: Hash, hint: "Quantities, scores, sizes" },
  ] },
  { name: "Text and contact", kinds: [
    { type: "long_text", icon: AlignLeft, hint: "Notes and descriptions" },
    { type: "email", icon: Mail, hint: "An email address" },
    { type: "phone", icon: Phone, hint: "A phone number" },
    { type: "url", icon: Link, hint: "A web address" },
    { type: "country", icon: Earth, hint: "A country, with its flag and map position" },
    { type: "colour", icon: Palette, hint: "A colour from the palette" },
    { type: "changed_by", icon: UserRoundCheck, hint: "Who last changed selected columns" },
    { type: "time", icon: Clock, hint: "A time of day without a date" },
    { type: "world_clock", icon: Globe, hint: "The current time in another time zone" },
    { type: "location", icon: MapPin, hint: "An address on the map" },
  ] },
  { name: "Numbers", kinds: [
    { type: "vote", icon: Vote, hint: "One vote per person" },
    { type: "progress", icon: ChartNoAxesColumn, hint: "The share of linked records or sub-items done" },
    { type: "currency", icon: PoundSterling, hint: "Money in one currency" },
    { type: "percent", icon: Percent, hint: "A percentage" },
    { type: "duration", icon: Timer, hint: "Hours and minutes" },
    { type: "rating", icon: Star, hint: "Stars out of five" },
  ] },
  { name: "Choices", kinds: [
    { type: "multi_select", icon: ListChecks, hint: "Several options from a list" },
    { type: "tags", icon: Tags, hint: "Free keywords" },
    { type: "checkbox", icon: SquareCheck, hint: "Done or not" },
  ] },
  { name: "People and time", kinds: [
    { type: "people", icon: Users, hint: "Several people" },
    { type: "team", icon: UsersRound, hint: "A team" },
    { type: "datetime", icon: CalendarClock, hint: "A day and a time" },
    { type: "date_range", icon: CalendarRange, hint: "From one day to another" },
    { type: "time_tracking", icon: Clock, hint: "A timer and hours, on each record's card" },
  ] },
  { name: "Connect", kinds: [
    { type: "link", icon: Link2, hint: "One record type or selected boards" },
    { type: "dependency", icon: GitBranch, hint: "What this waits for" },
    { type: "file", icon: Paperclip, hint: "Attachments" },
    { type: "signature", icon: PenLine, hint: "A signature" },
  ] },
  // It opens its set-up drawer rather than adding at once.
  { name: "AI", kinds: [
    { type: "ai:summarise", icon: FileText, hint: "AI: a short summary of each record" },
    { type: "ai:classify", icon: Sparkles, hint: "AI: one of your labels for each record" },
    { type: "ai:extract", icon: ScanText, hint: "AI: one value pulled out of the text" },
    { type: "ai:suggest_assignee", icon: UserRoundSearch, hint: "AI: who on the board fits best" },
  ] },
];
export const ALL = KIND_GROUPS.flatMap((g) => g.kinds.map((k) => ({ ...k, group: g.name })));
export const kindIcon = (type: string): LucideIcon => (type === "ai" ? Sparkles : ALL.find((k) => k.type === type)?.icon ?? Type);
