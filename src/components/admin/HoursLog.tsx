import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import type { HoursEntry, HoursKind } from '../../lib/types'
import { formatDate, formatHours } from '../../lib/format'
import { Avatar, EmptyState, KindTag } from '../ui'

type KindFilter = 'all' | HoursKind

/** Rows saved together (one "Log hours" click) share created_at and details. */
interface Batch {
  key: string
  served_on: string
  description: string
  hours: number
  kind: HoursKind
  status: HoursEntry['status']
  post: HoursEntry['post']
  rows: HoursEntry[]
}

const PAGE = 40

const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`

const kindOf = (h: HoursEntry): HoursKind => h.kind ?? 'internal'

const monthOf = (day: string) =>
  new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })

export default function HoursLog({
  entries,
  roster,
  onChanged,
}: {
  /** Everyone, so the totals export lists members with no hours too. */
  roster: { id: string; full_name: string }[]
  entries: HoursEntry[]
  onChanged: () => Promise<void> | void
}) {
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<KindFilter>('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [shown, setShown] = useState(PAGE)
  const [busy, setBusy] = useState(false)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return entries.filter(
      (h) =>
        (kind === 'all' || kindOf(h) === kind) &&
        (!from || h.served_on >= from) &&
        (!to || h.served_on <= to) &&
        (!q ||
          h.description.toLowerCase().includes(q) ||
          (h.post?.title ?? '').toLowerCase().includes(q) ||
          (h.profile?.full_name ?? '').toLowerCase().includes(q)),
    )
  }, [entries, query, kind, from, to])

  const batches = useMemo(() => {
    const map = new Map<string, Batch>()
    for (const h of filtered) {
      const key = [h.created_at, h.served_on, h.description, h.hours, kindOf(h), h.post_id, h.status].join('|')
      let b = map.get(key)
      if (!b) {
        b = {
          key,
          served_on: h.served_on,
          description: h.description,
          hours: Number(h.hours),
          kind: kindOf(h),
          status: h.status,
          post: h.post,
          rows: [],
        }
        map.set(key, b)
      }
      b.rows.push(h)
    }
    return [...map.values()]
  }, [filtered])

  const totalHours = filtered.reduce((s, h) => s + Number(h.hours), 0)
  const members = new Set(filtered.map((h) => h.user_id)).size
  const visible = batches.slice(0, shown)

  async function run(op: PromiseLike<{ error: { message: string } | null }>) {
    setBusy(true)
    const { error } = await op
    if (error) window.alert(error.message)
    await onChanged()
    setBusy(false)
  }

  function removeOne(h: HoursEntry) {
    if (!window.confirm(`Delete ${formatHours(h.hours)} for ${h.profile?.full_name}?`)) return
    void run(supabase.from('hours_log').delete().eq('id', h.id))
  }

  function removeBatch(b: Batch) {
    if (!window.confirm(`Delete “${b.description}” for all ${b.rows.length} members?`)) return
    void run(supabase.from('hours_log').delete().in('id', b.rows.map((r) => r.id)))
  }

  function flipKind(b: Batch) {
    const next: HoursKind = b.kind === 'external' ? 'internal' : 'external'
    void run(supabase.from('hours_log').update({ kind: next }).in('id', b.rows.map((r) => r.id)))
  }

  function download(lines: string[], name: string) {
    // BOM so Excel reads it as UTF-8.
    const url = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${name}${from ? `-from-${from}` : ''}${to ? `-to-${to}` : ''}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  /** One row per member: approved internal hours in the date range, hours and minutes apart. */
  function exportTotals() {
    const minutes = new Map<string, number>()
    for (const h of entries) {
      if (kindOf(h) !== 'internal' || h.status !== 'approved') continue
      if ((from && h.served_on < from) || (to && h.served_on > to)) continue
      minutes.set(h.user_id, (minutes.get(h.user_id) ?? 0) + Number(h.hours) * 60)
    }
    const unit = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '')
    const rows = [...roster]
      .sort((a, b) => a.full_name.localeCompare(b.full_name))
      .map((m) => {
        const total = Math.round(minutes.get(m.id) ?? 0)
        return [m.full_name, unit(Math.floor(total / 60), 'hour'), unit(total % 60, 'minute')]
      })
    download(
      [['Name', 'Hours', 'Minutes'], ...rows].map((r) => r.map(cell).join(',')),
      'internal-hours',
    )
  }

  function exportCsv() {
    const lines = [
      ['Date', 'Member', 'Hours', 'Type', 'What', 'Event', 'Status', 'Logged'].map(cell).join(','),
      ...filtered.map((h) =>
        [
          h.served_on,
          h.profile?.full_name,
          Number(h.hours).toFixed(2),
          kindOf(h),
          h.description,
          h.post?.title,
          h.status,
          h.created_at.slice(0, 10),
        ]
          .map(cell)
          .join(','),
      ),
    ]
    download(lines, 'hours-log')
  }

  return (
    <section className="min-w-0">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="font-[family-name:var(--font-display)] text-lg font-semibold">All logs</h3>
        <div className="flex gap-4 text-xs font-semibold text-navy-600 dark:text-navy-200">
          <button type="button" className="hover:underline" onClick={exportTotals}>
            Export totals
          </button>
          <button
            type="button"
            className="hover:underline disabled:opacity-40"
            onClick={exportCsv}
            disabled={filtered.length === 0}
          >
            Export all
          </button>
        </div>
      </div>

      <div className="space-y-2">
        <input
          type="search"
          className="field"
          placeholder="Search member, event or description"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setShown(PAGE)
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-[var(--line)] p-1 text-xs">
            {(['all', 'internal', 'external'] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => {
                  setKind(k)
                  setShown(PAGE)
                }}
                className={`rounded-lg px-3 py-1 font-medium capitalize transition ${
                  kind === k ? 'bg-navy-600 text-white' : 'muted'
                }`}
              >
                {k}
              </button>
            ))}
          </div>
          <input
            type="date"
            aria-label="From"
            className="field w-auto py-1.5 text-xs"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <span className="text-xs muted">–</span>
          <input
            type="date"
            aria-label="To"
            className="field w-auto py-1.5 text-xs"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
          {(query || kind !== 'all' || from || to) && (
            <button
              type="button"
              className="text-xs font-semibold muted hover:underline"
              onClick={() => {
                setQuery('')
                setKind('all')
                setFrom('')
                setTo('')
              }}
            >
              Reset
            </button>
          )}
        </div>
        <p className="text-xs muted">
          {filtered.length} entries · {formatHours(totalHours)} · {members} members
        </p>
      </div>

      {batches.length === 0 ? (
        <div className="mt-4">
          <EmptyState icon="⏱️" title={entries.length ? 'Nothing matches' : 'No hours logged yet'} />
        </div>
      ) : (
        <div className="mt-3">
          {visible.map((b, i) => {
            const month = monthOf(b.served_on)
            const heading = i === 0 || monthOf(visible[i - 1].served_on) !== month
            const expanded = open === b.key
            const one = b.rows.length === 1 ? b.rows[0] : null

            return (
              <div key={b.key}>
                {heading && <p className={`label mb-2 ${i === 0 ? '' : 'mt-5'}`}>{month}</p>}
                <div className="card mb-2 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setOpen(expanded ? null : b.key)}
                    aria-expanded={expanded}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left"
                  >
                    {one ? (
                      <Avatar name={one.profile?.full_name ?? '?'} url={one.profile?.avatar_url} size={30} />
                    ) : (
                      <span className="grid size-[30px] shrink-0 place-items-center rounded-full bg-[var(--surface)] text-xs font-semibold">
                        {b.rows.length}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        {one ? one.profile?.full_name : b.description}
                      </p>
                      <p className="truncate text-xs muted">
                        {formatDate(b.served_on)} · {formatHours(b.hours)}
                        {one ? ` · ${b.description}` : ' each'}
                      </p>
                    </div>
                    {b.status !== 'approved' && (
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-gold-600 dark:text-gold-300">
                        {b.status}
                      </span>
                    )}
                    {b.kind === 'external' && <KindTag kind="external" />}
                    <span aria-hidden className={`text-xs muted transition ${expanded ? 'rotate-90' : ''}`}>
                      ›
                    </span>
                  </button>

                  {expanded && (
                    <div className="border-t border-[var(--line)] bg-[var(--surface)] px-4 py-3">
                      {b.post && (
                        <Link
                          to={`/post/${b.post.slug}`}
                          className="mb-2 block text-xs font-semibold text-navy-600 hover:underline dark:text-navy-200"
                        >
                          {b.post.title} →
                        </Link>
                      )}
                      <ul className="flex flex-wrap gap-1.5">
                        {b.rows.map((h) => (
                          <li
                            key={h.id}
                            className="flex items-center rounded-lg border border-[var(--line)] bg-[var(--card)] text-xs"
                          >
                            <Link to={`/members/${h.user_id}`} className="flex items-center gap-1.5 py-0.5 pl-0.5 pr-1">
                              <Avatar name={h.profile?.full_name ?? '?'} url={h.profile?.avatar_url} size={20} />
                              {h.profile?.full_name ?? 'Member'}
                            </Link>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => removeOne(h)}
                              aria-label={`Delete for ${h.profile?.full_name ?? 'member'}`}
                              className="mr-0.5 grid size-5 place-items-center rounded-full muted transition hover:bg-red-500/10 hover:text-red-600"
                            >
                              ×
                            </button>
                          </li>
                        ))}
                      </ul>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          className="btn btn-ghost py-1 text-xs"
                          disabled={busy}
                          onClick={() => flipKind(b)}
                        >
                          Make {b.kind === 'external' ? 'internal' : 'external'}
                        </button>
                        {b.rows.length > 1 && (
                          <button
                            type="button"
                            className="btn btn-danger py-1 text-xs"
                            disabled={busy}
                            onClick={() => removeBatch(b)}
                          >
                            Delete all {b.rows.length}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )
          })}

          {batches.length > shown && (
            <button
              type="button"
              className="btn btn-ghost mt-2 w-full py-1.5 text-sm"
              onClick={() => setShown((n) => n + PAGE)}
            >
              Show more ({batches.length - shown})
            </button>
          )}
        </div>
      )}
    </section>
  )
}
