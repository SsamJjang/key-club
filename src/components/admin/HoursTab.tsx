import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../context/AuthContext'
import type { HoursEntry, HoursKind, Post, Profile } from '../../lib/types'
import { dayKey, formatDate, formatHours, isRecurring, occurrences } from '../../lib/format'
import type { SignupRow } from '../../lib/rsvp'
import { Avatar, Notice, Spinner } from '../ui'
import HoursInput from '../HoursInput'
import HoursLog from './HoursLog'

/**
 * Officers enter hours on members' behalf — members cannot submit their own.
 * Awarding for an event pre-selects everyone who signed up. Internal hours
 * come from club events; external hours are service done elsewhere.
 */
export default function HoursTab() {
  const { profile } = useAuth()
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [events, setEvents] = useState<Post[]>([])
  const [log, setLog] = useState<HoursEntry[]>([])
  const [eventSignups, setEventSignups] = useState<SignupRow[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [query, setQuery] = useState('')
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null)
  const [form, setForm] = useState({
    kind: 'internal' as HoursKind,
    hours: '',
    description: '',
    served_on: new Date().toISOString().slice(0, 10),
    post_id: '',
  })

  const load = useCallback(async () => {
    const [profileRes, eventRes, logRows] = await Promise.all([
      supabase.from('profiles').select('*').order('full_name'),
      supabase
        .from('posts')
        .select('*')
        .eq('category', 'event')
        .order('starts_at', { ascending: false })
        .limit(50),
      loadAllHours(),
    ])
    setProfiles((profileRes.data as Profile[]) ?? [])
    setEvents((eventRes.data as Post[]) ?? [])
    setLog(logRows)
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // Picking an event pre-fills its hours, description, date, and attendees.
  async function pickEvent(postId: string) {
    setForm((f) => ({ ...f, post_id: postId }))
    setEventSignups([])
    if (!postId) return

    const event = events.find((e) => e.id === postId)
    if (!event) return

    const { data } = await supabase
      .from('event_signups')
      .select('user_id, occurs_on')
      .eq('post_id', postId)
      // Only people with a spot: not draw entrants or alternates who didn't get in.
      .eq('status', 'going')
    const rows = (data as SignupRow[]) ?? []
    setEventSignups(rows)

    // For a series, default to the most recent date that has already
    // happened — that is the session being logged. An event whose hours are
    // still TBD has no number to prefill, so whatever is typed stays.
    const all = occurrences(event)
    const past = all.filter((d) => d.getTime() <= Date.now())
    const served = past[past.length - 1] ?? all[0] ?? null
    const servedKey = served ? dayKey(served) : form.served_on

    setSelected(new Set(attendeesFor(event, rows, servedKey)))
    setForm((f) => ({
      ...f,
      post_id: postId,
      hours: event.service_hours != null ? String(event.service_hours) : f.hours,
      description: f.description || event.title,
      served_on: servedKey,
    }))
  }

  /**
   * Who signed up for the date being logged. A one-date event has no date on
   * its sign-ups, so everyone counts; a series narrows to that day's list.
   */
  function attendeesFor(event: Post, rows: SignupRow[], servedOn: string) {
    const forDate = isRecurring(event) ? rows.filter((r) => r.occurs_on === servedOn) : rows
    return forDate.map((r) => r.user_id)
  }

  /** Re-apply the sign-up list after the officer changes the date by hand. */
  function reselectForDate() {
    const event = events.find((e) => e.id === form.post_id)
    if (!event) return
    setSelected(new Set(attendeesFor(event, eventSignups, form.served_on)))
  }

  const pickedEvent = events.find((e) => e.id === form.post_id) ?? null
  const dateAttendees = pickedEvent
    ? attendeesFor(pickedEvent, eventSignups, form.served_on).length
    : 0

  async function award(e: React.FormEvent) {
    e.preventDefault()
    if (selected.size === 0) {
      setMsg({ tone: 'error', text: 'Pick at least one member.' })
      return
    }
    const hours = Number(form.hours)
    if (!(hours > 0) || hours > 24) {
      setMsg({ tone: 'error', text: 'Hours each must be more than 0 and at most 24 hrs.' })
      return
    }
    setSaving(true)
    setMsg(null)

    // "External - Beach cleanup" still works as a shorthand.
    const prefixed = EXTERNAL_PREFIX.test(form.description)
    const kind: HoursKind = prefixed ? 'external' : form.kind
    const description = form.description.replace(EXTERNAL_PREFIX, '').trim() || 'External service'

    const rows = [...selected].map((userId) => ({
      user_id: userId,
      post_id: kind === 'external' ? null : form.post_id || null,
      // Only sent when external, so this works before migration 015 runs.
      ...(kind === 'external' ? { kind } : {}),
      hours,
      description,
      served_on: form.served_on,
      status: 'approved',
      created_by: profile?.id ?? null,
      reviewed_by: profile?.id ?? null,
      reviewed_at: new Date().toISOString(),
    }))

    const { error } = await supabase.from('hours_log').insert(rows)

    if (error) setMsg({ tone: 'error', text: error.message })
    else {
      setMsg({
        tone: 'success',
        text: `Logged ${formatHours(hours)} for ${rows.length} member${rows.length === 1 ? '' : 's'}.`,
      })
      setSelected(new Set())
      setForm({ kind: form.kind, hours: '', description: '', served_on: form.served_on, post_id: '' })
      await load()
    }
    setSaving(false)
  }

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return profiles.filter((p) => !q || p.full_name.toLowerCase().includes(q))
  }, [profiles, query])

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  if (loading) return <Spinner />

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <form onSubmit={award} className="card h-fit space-y-4 p-6">
        <h3 className="font-[family-name:var(--font-display)] text-lg font-semibold">
          Log hours for members
        </h3>

        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

        <div className="grid grid-cols-2 rounded-xl border border-[var(--line)] p-1" role="radiogroup">
          {(['internal', 'external'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={form.kind === k}
              onClick={() => {
                setForm((f) => ({ ...f, kind: k, post_id: k === 'external' ? '' : f.post_id }))
                if (k === 'external') setEventSignups([])
              }}
              className={`rounded-lg py-1.5 text-sm font-medium transition ${
                form.kind === k ? 'bg-navy-600 text-white' : 'muted'
              }`}
            >
              {k === 'internal' ? 'Internal' : 'External'}
            </button>
          ))}
        </div>

        {form.kind === 'internal' && (
          <div>
            <label className="label">Event</label>
            <select
              className="field"
              value={form.post_id}
              onChange={(e) => void pickEvent(e.target.value)}
            >
              <option value="">None</option>
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.title}
                  {ev.recurrence_note
                    ? ` — ${ev.recurrence_note}`
                    : ev.starts_at
                      ? ` — ${formatDate(ev.starts_at)}`
                      : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Time each</label>
            <HoursInput
              required
              maxHours={24}
              value={form.hours}
              onChange={(hours) => setForm({ ...form, hours })}
            />
          </div>
          <div>
            <label className="label">Date served</label>
            <input
              type="date"
              required
              className="field"
              value={form.served_on}
              onChange={(e) => setForm({ ...form, served_on: e.target.value })}
            />
          </div>
        </div>

        {/* Changing the date by hand does not silently rewrite a selection the
            officer may have already adjusted — it offers instead. */}
        {pickedEvent && isRecurring(pickedEvent) && (
          <button
            type="button"
            onClick={reselectForDate}
            className="btn btn-ghost w-full py-1.5 text-xs"
          >
            Select the {dateAttendees} member{dateAttendees === 1 ? '' : 's'} signed up for{' '}
            {formatDate(form.served_on)}
          </button>
        )}

        <div>
          <label className="label">What they did</label>
          <textarea
            rows={3}
            required
            className="field resize-y"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder={form.kind === 'external' ? 'Where and what' : 'Sorted donations at the food bank.'}
          />
        </div>

        <div>
          <div className="flex items-center justify-between">
            <span className="label mb-0">Members ({selected.size} selected)</span>
            <div className="flex gap-3 text-xs font-semibold">
              <button
                type="button"
                className="text-navy-600 hover:underline dark:text-navy-200"
                onClick={() => setSelected(new Set(visible.map((p) => p.id)))}
              >
                Select all
              </button>
              <button
                type="button"
                className="text-navy-600 hover:underline dark:text-navy-200"
                onClick={() => setSelected(new Set())}
              >
                Clear
              </button>
            </div>
          </div>

          <input
            type="search"
            className="field mt-2"
            placeholder="Filter members…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />

          <ul className="mt-2 max-h-72 overflow-y-auto rounded-xl border border-[var(--line)]">
            {visible.map((p) => (
              <li key={p.id} className="border-b border-[var(--line)] last:border-0">
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={selected.has(p.id)}
                    onChange={() => toggle(p.id)}
                  />
                  <Avatar name={p.full_name} url={p.avatar_url} size={26} />
                  <span className="flex-1 truncate">{p.full_name}</span>
                  <span className="text-xs muted">{p.grade ?? ''}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>

        <button type="submit" className="btn btn-primary w-full" disabled={saving}>
          {saving ? 'Logging…' : `Log hours for ${selected.size} member${selected.size === 1 ? '' : 's'}`}
        </button>
      </form>

      <HoursLog entries={log} roster={profiles} onChanged={load} />
    </div>
  )
}

const EXTERNAL_PREFIX = /^\s*external\s*[-–—:]\s*/i

/** Every hours row ever logged. PostgREST caps a response, so page through. */
async function loadAllHours(): Promise<HoursEntry[]> {
  const PAGE = 1000
  const all: HoursEntry[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('hours_log')
      .select(
        '*, profile:profiles!user_id(id, full_name, avatar_url, grade), post:posts!post_id(id, slug, title)',
      )
      .order('served_on', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, from + PAGE - 1)
    if (error || !data) break
    all.push(...(data as HoursEntry[]))
    if (data.length < PAGE) break
  }
  return all
}
