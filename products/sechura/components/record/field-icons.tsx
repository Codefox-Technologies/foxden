import {
  AlarmClock, AtSign, Calendar, CalendarClock, CalendarRange, CheckSquare, CircleDot, Clock, Coins, Earth, FileText, Flag, Globe, Hash, Link2, List, ListChecks,
  Palette, ThumbsUp, UserPen,
  MapPin, MousePointerClick, Paperclip, Percent, PenLine, Phone, Sigma, Sparkles, Star, Tag, Timer, Type, User, Users, UsersRound, Workflow,
  type LucideIcon,
} from "lucide-react";
import type { FieldTypeKey } from "@/lib/core/types";

const ICONS: Record<FieldTypeKey, LucideIcon> = {
  text: Type, long_text: FileText, email: AtSign, phone: Phone, url: Globe,
  number: Hash, currency: Coins, percent: Percent, duration: Timer, rating: Star,
  status: CircleDot, select: List, multi_select: ListChecks, tags: Tag, checkbox: CheckSquare,
  date: Calendar, datetime: CalendarClock, date_range: CalendarRange,
  person: User, people: Users, team: UsersRound,
  link: Link2, dependency: Workflow,
  file: Paperclip, signature: PenLine, location: MapPin,
  button: MousePointerClick, time_tracking: Clock,
  formula: Sigma, lookup: Link2, rollup: Sigma,
  ai: Sparkles,
  time: AlarmClock, country: Flag, colour: Palette, vote: ThumbsUp, world_clock: Earth, changed_by: UserPen,
};

export function FieldIcon({ type }: { type: FieldTypeKey }) {
  const Icon = ICONS[type] ?? Type;
  return <Icon className="sx-prop-icon" size={14} strokeWidth={1.75} aria-hidden />;
}
