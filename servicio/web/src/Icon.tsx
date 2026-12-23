// Iconos de trazo, dibujados aquí para no cargar una librería entera por veinte.
const PATHS = {
  menu: "M4 7h16M4 12h16M4 17h16",
  back: "M15 5l-7 7 7 7",
  search: "M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM20 20l-4-4",
  refresh: "M20 11a8 8 0 0 0-14.6-4.5M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5M20 20v-4h-4",
  clip: "M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8",
  star: "M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.6L12 16.7l-5.1 2.7 1-5.6-4.1-4 5.7-.8z",
  flag: "M5 21V4M5 4h11l-2 4 2 4H5",
  pin: "M9 4h6l-1 5 4 4H6l4-4zM12 13v8",
  mail: "M4 6h16v12H4zM4 7l8 6 8-6",
  mailUnread: "M4 6h11M20 11v7H4V6M4 7l8 6 5-3.7M19.5 7.5a2 2 0 1 0 0-.01",
  inbox: "M4 13l2-8h12l2 8M4 13v6h16v-6M4 13h5l1 2h4l1-2h5",
  drafts: "M14.5 5.5l4 4M4 20l1-5L16 4l4 4L9 19zM4 20h16",
  sent: "M4 12l16-8-6 16-3-7zM11 13l9-9",
  archive: "M4 5h16v4H4zM5 9v10h14V9M10 13h4",
  trash: "M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13M10 11v5M14 11v5",
  junk: "M4 8l3-4h10l3 4v11H4zM4 8h16M9 12l6 6M15 12l-6 6",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  folder: "M3 6h6l2 2h10v11H3z",
  tag: "M3 12V4h8l10 10-8 8zM7.5 8.5a1 1 0 1 0 0-.01",
  all: "M4 5h16M4 10h16M4 15h16M4 20h10",
  filter: "M4 6h16M7 12h10M10 18h4",
  chevron: "M9 6l6 6-6 6",
  down: "M6 9l6 6 6-6",
  up: "M6 15l6-6 6 6",
  upEnd: "M6 18l6-6 6 6M6 11l6-6 6 6",
  downEnd: "M6 6l6 6 6-6M6 13l6 6 6-6",
  at: "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  check: "M5 12.5l4.5 4.5L19 7",
  copy: "M9 9h11v11H9zM15 9V4H4v11h5",
  bolt: "M13 3 5 13.5h6l-1 7.5 8-10.5h-6z",
  terminal: "M4 5h16v14H4zM7.5 9.5l3 2.5-3 2.5M12.5 15h4",
  print: "M7 9V4h10v5M7 17H4v-8h16v8h-3M7 13h10v7H7z",
  trashSmall: "M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 13.5l1.6 1.2-2 3.4-1.9-.7a7.6 7.6 0 0 1-2 1.2L14.8 21h-4l-.3-2.4a7.6 7.6 0 0 1-2-1.2l-1.9.7-2-3.4 1.6-1.2a7.7 7.7 0 0 1 0-2.4L4.6 9.9l2-3.4 1.9.7a7.6 7.6 0 0 1 2-1.2L10.8 3h4l.3 2.4a7.6 7.6 0 0 1 2 1.2l1.9-.7 2 3.4-1.6 1.2a7.7 7.7 0 0 1 0 2.4z",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5a1 1 0 1 0 0-.01",
  close: "M6 6l12 12M18 6L6 18",
  reply: "M10 8l-5 4.5 5 4.5M5 12.5h9a5 5 0 0 1 5 5V19",
  sortAsc: "M7 18V6M4 9l3-3 3 3M13 7h7M13 12h5M13 17h3",
  replyAll: "M13 8l-5 4.5 5 4.5M8 12.5h6a5 5 0 0 1 5 5V19M8 8l-5 4.5L8 17",
  forward: "M14 8l5 4.5-5 4.5M19 12.5h-9a5 5 0 0 0-5 5V19",
  compose: "M12 20h8M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
  listBullet: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  listNumber: "M10 6h10M10 12h10M10 18h10M4 4.5h1.5V9M4 9h3M4 14.5a1.5 1.5 0 0 1 3 0c0 1.5-3 2-3 4h3",
  indent: "M4 5h16M11 10h9M11 14h9M4 19h16M4 9.5l3 2.5-3 2.5",
  outdent: "M4 5h16M11 10h9M11 14h9M4 19h16M7 9.5l-3 2.5 3 2.5",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  clearFormat: "M6 5h12M12 5l-3 14M14.5 14.5l5 5M19.5 14.5l-5 5",
  textColor: "M7 16L12 4l5 12M8.7 12h6.6",
  highlight: "M5 20h6M14.5 4.5l5 5-7.5 7.5H7v-5z",
  lock: "M6 11h12v9H6zM8 11V7.5a4 4 0 0 1 8 0V11",
  lockOpen: "M6 11h12v9H6zM8 11V7.5a4 4 0 0 1 7.5-2",
  shield: "M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z",
  shieldCheck: "M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3zM9 12l2 2 4-4",
  key: "M7.5 14.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7zM11 11h10M18 11v3M21 11v2",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, filled = false, label, size = 20 }: { name: IconName; filled?: boolean; label?: string; size?: number }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden={label ? undefined : true} role={label ? "img" : undefined} aria-label={label}>
      <path d={PATHS[name]} fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
