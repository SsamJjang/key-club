import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { initials } from '../lib/format'
import { CATEGORY_LABEL, HOURS_KIND_LABEL, ROLE_LABEL, type Category, type HoursKind, type Role } from '../lib/types'

export function Avatar({
  name,
  url,
  size = 40,
}: {
  name: string
  url?: string | null
  size?: number
}) {
  const style = { width: size, height: size, fontSize: size * 0.36 }
  if (url) {
    return (
      <img
        src={url}
        alt=""
        style={style}
        referrerPolicy="no-referrer"
        className="rounded-full object-cover shrink-0"
      />
    )
  }
  return (
    <div
      style={style}
      className="rounded-full shrink-0 grid place-items-center font-semibold bg-navy-100 text-navy-700 dark:bg-navy-800 dark:text-navy-100"
      aria-hidden
    >
      {initials(name)}
    </div>
  )
}

/** Plain label text — the site uses no pills. */
const LABEL = 'text-xs font-medium'

export function CategoryBadge({ category }: { category: Category }) {
  return <span className={`${LABEL} muted`}>{CATEGORY_LABEL[category]}</span>
}

export function RoleBadge({ role }: { role: Role }) {
  if (role === 'member') return null
  return <span className={`${LABEL} text-gold-600 dark:text-gold-300`}>{ROLE_LABEL[role]}</span>
}

export function KindTag({ kind }: { kind: HoursKind }) {
  return (
    <span className={`${LABEL} shrink-0 ${kind === 'external' ? 'text-sky-700 dark:text-sky-300' : 'muted'}`}>
      {HOURS_KIND_LABEL[kind]}
    </span>
  )
}

/** An elected seat — President, VP, and so on. */
export function BoardBadge({ label }: { label?: string | null }) {
  if (!label) return null
  return <span className={`${LABEL} text-gold-600 dark:text-gold-300`}>{label}</span>
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-16 muted text-sm">
      <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
      {label}…
    </div>
  )
}

export function EmptyState({
  title,
  children,
}: {
  /** Ignored; kept so callers don't all change. */
  icon?: string
  title: string
  children?: ReactNode
}) {
  return (
    <div className="card lanes flex flex-col items-center px-6 py-14 text-center">
      <p className="display text-2xl">{title}</p>
      {children && <p className="mt-2 text-sm muted max-w-sm mx-auto">{children}</p>}
    </div>
  )
}

export function Notice({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'error' | 'success'
  children: ReactNode
}) {
  const tones = {
    info: 'bg-navy-50 text-navy-700 border-navy-200 dark:bg-navy-800/60 dark:text-navy-100 dark:border-navy-700',
    error:
      'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-200 dark:border-red-900',
    success:
      'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-900',
  }
  return (
    <div className={`rounded-xl border px-4 py-3 text-sm ${tones[tone]}`} role="status">
      {children}
    </div>
  )
}

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  action,
}: {
  eyebrow?: string
  title: string
  subtitle?: string
  action?: ReactNode
}) {
  return (
    <header className="mb-10 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1 className="display mt-2 text-5xl sm:text-6xl">{title}</h1>
        {subtitle && <p className="mt-3 max-w-2xl muted">{subtitle}</p>}
      </div>
      {action}
    </header>
  )
}

/** A section heading inside a page: eyebrow, serif title, optional "see all" link. */
export function SectionTitle({
  eyebrow,
  title,
  link,
}: {
  eyebrow?: string
  title: string
  link?: { to: string; label: string }
}) {
  return (
    <div className="mb-5 flex items-end justify-between gap-4">
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h2 className="display mt-1.5 text-3xl sm:text-4xl">{title}</h2>
      </div>
      {link && (
        <Link
          to={link.to}
          className="shrink-0 text-sm font-semibold text-navy-600 hover:underline dark:text-navy-200"
        >
          {link.label} →
        </Link>
      )}
    </div>
  )
}

export function Stat({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="card px-4 py-3">
      <div className="display num text-3xl">{value}</div>
      <div className="mt-1 text-[11px] font-semibold uppercase tracking-wider muted">{label}</div>
    </div>
  )
}

/** Where a member stands on this semester's fundraiser requirement. */
export function FundraiserStatus({
  standing,
}: {
  standing: { semester: string; semester_count: number; required: number; requirement_met: boolean } | null
}) {
  if (!standing) return null
  const met = standing.requirement_met
  return (
    <div className="card flex items-center justify-between gap-3 px-4 py-3">
      <div>
        <div className="font-[family-name:var(--font-display)] text-2xl font-semibold">
          {standing.semester_count}
          <span className="text-sm font-normal muted"> / {standing.required}</span>
        </div>
        <div className="mt-0.5 text-xs uppercase tracking-wide muted">
          Fundraisers · {standing.semester}
        </div>
      </div>
      <span
        className={`text-sm font-medium ${
          met ? 'text-emerald-700 dark:text-emerald-300' : 'text-gold-600 dark:text-gold-300'
        }`}
      >
        {met ? 'Done' : 'Needed'}
      </span>
    </div>
  )
}
