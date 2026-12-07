/**
 * 线性图标集（stroke 继承 currentColor）。
 * 全部为 24x24 viewBox，stroke-width 1.8，风格对齐 N++ 侧边栏图标。
 */

const wrap = (d: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

export const ICONS = {
  /* 导航 */
  home: wrap('<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/><path d="M9.5 20v-6h5v6"/>'),
  box: wrap('<path d="M21 8 12 3 3 8v8l9 5 9-5V8Z"/><path d="m3 8 9 5 9-5"/><path d="M12 13v8"/>'),
  compass: wrap('<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>'),
  layers: wrap('<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/><path d="m3 17.5 9 5 9-5"/>'),
  shield: wrap('<path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6l-7-3Z"/><path d="m9 12 2 2 4-4"/>'),
  cog: wrap(
    '<circle cx="12" cy="12" r="3.2"/><path d="M19.2 14.6a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.7 19.3a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.3 15a1.7 1.7 0 0 0-1.56-1.03H2.7a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.3 8.7a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 8.7 4.3h.05A1.7 1.7 0 0 0 9.78 2.74V2.7a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.05a1.7 1.7 0 0 0 1.56 1.03h.09a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.56 1.03Z"/>'
  ),

  /* 操作 */
  search: wrap('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>'),
  plus: wrap('<path d="M12 5v14"/><path d="M5 12h14"/>'),
  minus: wrap('<path d="M5 12h14"/>'),
  close: wrap('<path d="M6 6 18 18"/><path d="M18 6 6 18"/>'),
  check: wrap('<path d="m4 12.5 5.5 5.5L20 6.5"/>'),
  refresh: wrap('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 4.5V10h-5.5"/>'),
  folder: wrap('<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2.5h9A1.5 1.5 0 0 1 21 10v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V7.5Z"/>'),
  download: wrap('<path d="M12 3.5v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4 20h16"/>'),
  upload: wrap('<path d="M12 20.5v-11"/><path d="m7.5 13.5 4.5-4.5 4.5 4.5"/><path d="M4 4h16"/>'),
  trash: wrap('<path d="M4 7h16"/><path d="M9.5 7V5.2A1.2 1.2 0 0 1 10.7 4h2.6a1.2 1.2 0 0 1 1.2 1.2V7"/><path d="M6.5 7l.8 12.1a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7"/><path d="M10.5 11v6"/><path d="M13.5 11v6"/>'),
  edit: wrap('<path d="M4 20h4l10-10-4-4L4 16v4Z"/><path d="m14.5 5.5 4 4"/>'),
  eye: wrap('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>'),
  link: wrap('<path d="M10 13.5a4 4 0 0 0 5.7 0l2.8-2.8a4 4 0 0 0-5.7-5.7l-1.6 1.6"/><path d="M14 10.5a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 0 0 5.7 5.7l1.6-1.6"/>'),
  power: wrap('<path d="M12 3.5v8"/><path d="M7 6.5a7 7 0 1 0 10 0"/>'),
  grip: wrap('<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>'),
  chevronDown: wrap('<path d="m6 9 6 6 6-6"/>'),
  chevronRight: wrap('<path d="m9 6 6 6-6 6"/>'),
  chevronLeft: wrap('<path d="m15 6-6 6 6 6"/>'),
  arrowLeft: wrap('<path d="M19 12H5"/><path d="m11 6-6 6 6 6"/>'),
  arrowUp: wrap('<path d="M12 19V5"/><path d="m6 11 6-6 6 6"/>'),
  arrowDown: wrap('<path d="M12 5v14"/><path d="m6 13 6 6 6-6"/>'),
  filter: wrap('<path d="M4 6h16"/><path d="M7 12h10"/><path d="M10 18h4"/>'),
  grid: wrap('<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>'),
  list: wrap('<path d="M4 6.5h16"/><path d="M4 12h16"/><path d="M4 17.5h16"/>'),
  collapse: wrap('<path d="M17 8H9.5A2.5 2.5 0 0 0 7 10.5V17"/><path d="m10 11 3-3-3-3"/><path d="M7 17h10"/>'),
  expand: wrap('<path d="M7 16h7.5A2.5 2.5 0 0 0 17 13.5V7"/><path d="m14 13-3 3 3 3"/><path d="M17 7H7"/>'),
  star: wrap('<path d="m12 3.5 2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 10l6.1-.9L12 3.5Z"/>'),
  clock: wrap('<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 1.8"/>'),
  save: wrap('<path d="M5 4h11l3 3v13H5V4Z"/><path d="M8.5 4v5h7V4"/><path d="M8.5 20v-6h7v6"/>'),
  info: wrap('<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="7.8" r="1" fill="currentColor" stroke="none"/>'),
  alert: wrap('<path d="M12 4 3 20h18L12 4Z"/><path d="M12 10v4.5"/><circle cx="12" cy="17.3" r="1" fill="currentColor" stroke="none"/>'),
  spark: wrap('<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z"/><path d="M18.5 15.5 19.3 18l2.5.8-2.5.8-.8 2.4-.8-2.4-2.4-.8 2.4-.8.8-2.5Z"/>'),
  gamepad: wrap('<rect x="2.5" y="7.5" width="19" height="10" rx="4.5"/><path d="M7 10.5v3"/><path d="M5.5 12h3"/><circle cx="16" cy="11" r="1" fill="currentColor" stroke="none"/><circle cx="18.5" cy="13.5" r="1" fill="currentColor" stroke="none"/>'),
  image: wrap('<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="m5 17 4.5-4.5 3.5 3.5 3-3L20.5 17"/>'),
  external: wrap('<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14.5V19a1.5 1.5 0 0 1-1.5 1.5H5.5A1.5 1.5 0 0 1 4 19V8a1.5 1.5 0 0 1 1.5-1.5H10"/>'),
  tag: wrap('<path d="M11.6 3.5H20v8.4L10.4 21.5a1.4 1.4 0 0 1-2 0L3 16a1.4 1.4 0 0 1 0-2l8.6-10.5Z"/><circle cx="16.2" cy="7.8" r="1.4"/>'),
  hash: wrap('<path d="M8.5 3.5 6.5 20.5"/><path d="M17.5 3.5 15.5 20.5"/><path d="M3.5 9h17"/><path d="M3 15h17"/>')
} as const;

export type IconName = keyof typeof ICONS;
