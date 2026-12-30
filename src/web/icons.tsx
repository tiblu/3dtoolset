/** Line icons, 24×24, stroke = currentColor. */
import type { ComponentType, ComponentChildren, SVGAttributes } from 'preact';

type P = { size?: number } & SVGAttributes<SVGSVGElement>;
const I = ({ size = 20, children, ...rest }: P & { children: ComponentChildren }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" {...rest}>{children}</svg>
);

export const IconBurger = (p: P) => <I {...p}><path d="M4 7h16M4 12h16M4 17h16" /></I>;
export const IconLogo = ({ size = 26 }: P) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    <rect width="32" height="32" rx="8" fill="#96DB02" />
    <path d="M16 6.5 25 11.5v9L16 25.5 7 20.5v-9z" fill="none" stroke="#132000" stroke-width="2.2" stroke-linejoin="round" />
    <path d="M7 11.5 16 16.5l9-5M16 16.5v9" fill="none" stroke="#132000" stroke-width="2.2" stroke-linejoin="round" />
  </svg>
);
export const IconShield = (p: P) => <I size={14} {...p}><path d="M12 3 5 6v5c0 4.5 3 8.5 7 10 4-1.5 7-5.5 7-10V6z" /><path d="m9 12 2 2 4-4" /></I>;
export const IconGear = (p: P) => <I {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></I>;
export const IconHelp = (p: P) => <I {...p}><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01" /></I>;
export const IconSearch = (p: P) => <I size={18} {...p}><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></I>;
export const IconHome = (p: P) => <I {...p}><path d="m4 11 8-7 8 7v9h-5v-6H9v6H4z" /></I>;
export const IconLayers = (p: P) => <I {...p}><path d="m12 3 9 5-9 5-9-5z" /><path d="m3 13 9 5 9-5" /><path d="m3 17.5 9 5 9-5" opacity=".6" /></I>;
export const IconCap = (p: P) => <I {...p}><rect x="3" y="15" width="18" height="5" rx="1.5" /><path d="M6 15V6h3v9M15 15V6h3v9M9 9.5h1.2M13.8 9.5H15" /></I>;
export const IconChevron = (p: P) => <I size={16} {...p}><path d="m6 9 6 6 6-6" /></I>;
export const IconDownload = (p: P) => <I size={18} {...p}><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></I>;
export const IconLink = (p: P) => <I size={18} {...p}><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" /></I>;
export const IconTerminal = (p: P) => <I size={18} {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></I>;
export const IconCode = (p: P) => <I size={16} {...p}><path d="m8 7-5 5 5 5M16 7l5 5-5 5" /></I>;
export const IconCube = (p: P) => <I size={16} {...p}><path d="M12 3 20 7.5v9L12 21 4 16.5v-9z" /><path d="M4 7.5 12 12l8-4.5M12 12v9" /></I>;
export const IconRuler = (p: P) => <I size={16} {...p}><path d="M3 17 17 3l4 4L7 21z" /><path d="m7 13 2 2M10 10l2 2M13 7l2 2" /></I>;
export const IconPlus = (p: P) => <I size={18} {...p}><path d="M12 5v14M5 12h14" /></I>;
export const IconCheck = (p: P) => <I size={14} {...p}><path d="m5 12 5 5L20 7" /></I>;
export const IconFile = (p: P) => <I {...p}><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6" /></I>;
export const IconPlay = (p: P) => <I size={16} {...p}><path d="M7 5v14l12-7z" fill="currentColor" /></I>;
export const IconPause = (p: P) => <I size={16} {...p}><path d="M7 5h3v14H7zM14 5h3v14h-3z" fill="currentColor" /></I>;
export const IconStepBack = (p: P) => <I size={16} {...p}><path d="M17 5 8 12l9 7zM6 5v14" /></I>;
export const IconStepFwd = (p: P) => <I size={16} {...p}><path d="m7 5 9 7-9 7zM18 5v14" /></I>;
export const IconUp = (p: P) => <I size={14} {...p}><path d="m6 15 6-6 6 6" /></I>;
export const IconDown = (p: P) => <I size={14} {...p}><path d="m6 9 6 6 6-6" /></I>;
export const IconReload = (p: P) => <I size={16} {...p}><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></I>;
export const IconUndo = (p: P) => <I size={16} {...p}><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></I>;
export const IconClose = (p: P) => <I size={16} {...p}><path d="M6 6l12 12M18 6 6 18" /></I>;
export const IconEye = (p: P) => <I size={16} {...p}><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></I>;
export const IconExpand = (p: P) => <I {...p}><path d="M15 4h5v5M20 4l-6.5 6.5M9 20H4v-5M4 20l6.5-6.5" /></I>;
export const IconCollapse = (p: P) => <I {...p}><path d="M18.5 10.5h-5v-5M13.5 10.5 20 4M5.5 13.5h5v5M10.5 13.5 4 20" /></I>;
export const IconWarn = (p: P) => <I size={16} {...p}><path d="M12 3 2 20h20z" /><path d="M12 10v4M12 17h.01" /></I>;

export const TOOL_ICONS: Record<string, ComponentType<{ size?: number }>> = {
  'cad-viewer': IconCube,
  'gcode-viewer': IconLayers,
  'square-tube-end-cap': IconCap,
};
