// In-house line icons: 20pt grid, 1.5pt stroke, round caps and joins.
// Icons inherit currentColor. Decorative by default; pass `label` to expose one to assistive tech.
import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { label?: string; size?: number }

function Icon({ label, size = 20, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      {...rest}
    >
      {children}
    </svg>
  )
}

export const TemplatesIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2.5" y="3" width="15" height="14" rx="2" />
    <path d="M9 3v14M9 10h8.5" />
  </Icon>
)

export const ExternalIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 16 16 4M5.5 4H16v10.5" />
  </Icon>
)

export const GuideIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M10 5C7.5 3.5 4.5 3.5 2 4v12c2.5-.5 5.5-.5 8 1 2.5-1.5 5.5-1.5 8-1V4c-2.5-.5-5.5-.5-8 1v12" />
  </Icon>
)

export const SearchIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8.75" cy="8.75" r="5.25" />
    <path d="M12.75 12.75 16.5 16.5" />
  </Icon>
)

export const SettingsIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 6h7M14.5 6h2M3.5 14h2M9.5 14h7" />
    <circle cx="12.5" cy="6" r="2" />
    <circle cx="7.5" cy="14" r="2" />
  </Icon>
)

export const CloseIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5.5 5.5 14.5 14.5M14.5 5.5 5.5 14.5" />
  </Icon>
)

/** A stack of slides: the shelf and the empty state. */
export const DecksIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2.75" y="6.25" width="12.5" height="8" rx="1.75" />
    <path d="M5.25 3.75h10.25a1.75 1.75 0 0 1 1.75 1.75v6.25" />
  </Icon>
)

export const OpenIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.75 6.25V5A1.75 1.75 0 0 1 4.5 3.25h3l1.75 2h6.25A1.75 1.75 0 0 1 17.25 7v1" />
    <path d="M2.75 6.25v8.25c0 .97.78 1.75 1.75 1.75h10.07a1.75 1.75 0 0 0 1.7-1.33l1.18-4.67a1 1 0 0 0-.97-1.25H5.3a1.75 1.75 0 0 0-1.7 1.33L2.75 14" />
  </Icon>
)

export const PlayIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6.75 4.6v10.8a.75.75 0 0 0 1.13.65l8.5-5.4a.75.75 0 0 0 0-1.3l-8.5-5.4a.75.75 0 0 0-1.13.65Z" fill="currentColor" stroke="none" />
  </Icon>
)

export const ChevronLeftIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12.25 4.5 6.75 10l5.5 5.5" />
  </Icon>
)

export const ChevronRightIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M7.75 4.5 13.25 10l-5.5 5.5" />
  </Icon>
)

/** Black screen. */
export const MoonIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M16 11.6A6.5 6.5 0 0 1 8.4 4a6.5 6.5 0 1 0 7.6 7.6Z" />
  </Icon>
)

/** End presentation. */
export const EndIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="5" y="5" width="10" height="10" rx="2" />
  </Icon>
)

export const PhoneIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="5.75" y="2.75" width="8.5" height="14.5" rx="2" />
    <path d="M8.75 14.5h2.5" />
  </Icon>
)

export const SidebarIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2.75" y="4.25" width="14.5" height="11.5" rx="2" />
    <path d="M7.75 4.25v11.5M4.75 7.25h1M4.75 9.5h1" />
  </Icon>
)

export const MoreIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="5" cy="10" r="0.9" fill="currentColor" />
    <circle cx="10" cy="10" r="0.9" fill="currentColor" />
    <circle cx="15" cy="10" r="0.9" fill="currentColor" />
  </Icon>
)

export const LockIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="4.75" y="9" width="10.5" height="7.75" rx="2" />
    <path d="M7 9V6.75a3 3 0 0 1 6 0V9" />
  </Icon>
)

export const ExportIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M10 12.5V3.25M6.75 6.5 10 3.25l3.25 3.25" />
    <path d="M6.5 9.25H5.75a1.5 1.5 0 0 0-1.5 1.5v4.5a1.5 1.5 0 0 0 1.5 1.5h8.5a1.5 1.5 0 0 0 1.5-1.5v-4.5a1.5 1.5 0 0 0-1.5-1.5h-.75" />
  </Icon>
)

export const TrashIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.75 5.75h12.5M8 5.75V4.5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.25M5.5 5.75l.7 9.6a1.5 1.5 0 0 0 1.5 1.4h4.6a1.5 1.5 0 0 0 1.5-1.4l.7-9.6" />
  </Icon>
)

export const PauseIcon = (p: IconProps) => (
  <Icon {...p}>
    {/* Filled, to pair with the filled play icon. */}
    <rect x="5.5" y="4.5" width="3" height="11" rx="1" fill="currentColor" stroke="none" />
    <rect x="11.5" y="4.5" width="3" height="11" rx="1" fill="currentColor" stroke="none" />
  </Icon>
)

/** Reset the timer: a counter-clockwise arrow. */
export const ResetIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4.5 10a5.5 5.5 0 1 0 1.6-3.9" />
    <path d="M4.25 3.75v3h3" />
  </Icon>
)

/** White screen. */
export const SunIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="10" cy="10" r="3.25" />
    <path d="M10 2.75v1.5M10 15.75v1.5M2.75 10h1.5M15.75 10h1.5M4.87 4.87l1.06 1.06M14.07 14.07l1.06 1.06M4.87 15.13l1.06-1.06M14.07 5.93l1.06-1.06" />
  </Icon>
)

/** Swap the audience and presenter screens. */
export const SwapIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.75 7h11.5M12.25 4l3 3-3 3" />
    <path d="M16.25 13H4.75M7.75 10l-3 3 3 3" />
  </Icon>
)

export const EditIcon = (p: IconProps) => (
  <Icon {...p}><path d="m3 17 4-1 10-10-3-3L4 13l-1 4ZM12 5l3 3" /></Icon>
)
