// Inline marks rather than an icon dependency, drawn like the chassis' own (24-unit box, 1.75 stroke).
const svg = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

export const HomeIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1Z" /></svg>
);
export const SettingsIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.8 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.8-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3.1 14H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 3.1V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.8 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.8H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></svg>
);
export const PageIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8Z" /><path d="M14 3v5h5" /></svg>
);
export const SpaceIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></svg>
);
export const SearchIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
);
export const PlusIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M12 5v14M5 12h14" /></svg>
);
export const FilterIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M4 6h16M7 12h10M10 18h4" /></svg>
);
export const ChevronIcon =({ size = 14 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="m9 6 6 6-6 6" /></svg>
);
export const StarIcon = ({ size = 16, filled = false }: { size?: number; filled?: boolean }) => (
  <svg {...svg} width={size} height={size} fill={filled ? "currentColor" : "none"}><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-2.9-5.5 2.9 1-6.2L3 9.6l6.2-.9Z" /></svg>
);

/* space pass: what a page is (a doc, a folder, a file by its type), and the space's own controls. */
const fileOutline = <><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4" /></>;
export const DocIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}>{fileOutline}<path d="M8 13h8M8 17h8M8 9h2" /></svg>
);
export const FolderIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" /></svg>
);
export const PdfIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}>{fileOutline}<path d="M4 13h16v5H4Z" fill="currentColor" /></svg>
);
export const WordIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}>{fileOutline}<path d="m8 12 1.4 6 2.6-4 2.6 4L16 12" /></svg>
);
export const ImageIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" /></svg>
);
export const ArtifactIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M21 8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7Z" /><path d="m3.3 7 8.7 5 8.7-5M12 22V12" /></svg>
);
export const TrashIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
);
export const UploadIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12" /></svg>
);
export const LockIcon = ({ size = 14 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
);
export const PeopleIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" /></svg>
);
export const BriefcaseIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" /><rect x="2" y="6" width="20" height="14" rx="2" /></svg>
);

/* page pass */
export const MoreIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></svg>
);
export const HistoryIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" /></svg>
);
export const DownloadIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M12 4v11" /><path d="m7 10 5 5 5-5" /><path d="M5 20h14" /></svg>
);
export const MoveIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></svg>
);
export const PencilIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M4 20h4L19 9l-4-4L4 16Z" /><path d="m13.5 6.5 4 4" /></svg>
);

/* folders pass */
export const FolderPlusIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" /><path d="M12 10v6M9 13h6" /></svg>
);
export const TextIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M4 6h16M4 12h16M4 18h10" /></svg>
);

/* graph pass */
export const GraphIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><circle cx="6" cy="6" r="2.25" /><circle cx="18" cy="8" r="2.25" /><circle cx="9" cy="18" r="2.25" /><path d="m8.1 6.6 7.7 1M17 10.1l-6.5 6.2M6.7 8.2l1.6 7.6" /></svg>
);
export const PlayIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M7 5.5v13a.5.5 0 0 0 .77.42l10-6.5a.5.5 0 0 0 0-.84l-10-6.5A.5.5 0 0 0 7 5.5Z" /></svg>
);
export const PauseIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M8 5v14M16 5v14" /></svg>
);
export const ZoomInIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M12 5v14M5 12h14" /></svg>
);
export const ZoomOutIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M5 12h14" /></svg>
);
export const FitIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4" /></svg>
);
export const CloseIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M6 6l12 12M18 6 6 18" /></svg>
);
export const NewTabIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M14 4h6v6" /><path d="M20 4 11 13" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
);

/* shares pass */
export const ShareIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M12 3v12" /><path d="m7 8 5-5 5 5" /><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" /></svg>
);
export const LinkIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" /></svg>
);
export const MailIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></svg>
);

/* den v9 pass: a state's mark (components/StateChip.tsx), a named version, and the history's lanes. */
export const CheckCircleIcon = ({ size = 12 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><circle cx="12" cy="12" r="9" /><path d="m8 12.5 2.5 2.5L16 9.5" /></svg>
);
export const ClockIcon = ({ size = 12 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
);
export const AlertIcon = ({ size = 12 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><circle cx="12" cy="12" r="9" /><path d="M12 8v4.5M12 16h.01" /></svg>
);
export const InfoIcon = ({ size = 12 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
);
export const DotIcon = ({ size = 12 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><circle cx="12" cy="12" r="3" fill="currentColor" /></svg>
);
export const BookmarkIcon = ({ size = 12 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M6 3h12v18l-6-4-6 4Z" /></svg>
);
/* den v9 pass, the rail's spaces: a team space's shelf. */
export const ShelfIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="m16 6 4 14" /><path d="M12 6v14" /><path d="M8 8v12" /><path d="M4 4v16" /></svg>
);
/* space types pass: a pinned space (lucide's pin, as the shared rail draws its pins). */
export const PinIcon = ({ size = 16, filled = false }: { size?: number; filled?: boolean }) => (
  <svg {...svg} width={size} height={size} fill={filled ? "currentColor" : "none"}><path d="M12 17v5" /><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" /></svg>
);
/** Ask (a question, answered from the pages): a speech mark with a question in it. */
export const AskIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" /><path d="M9.8 9.6a2.3 2.3 0 0 1 4.4.8c0 1.5-2.2 2-2.2 3.2M12 16.4h.01" /></svg>
);
