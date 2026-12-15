import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import ColorPicker from '../components/ColorPicker'
import EventSchedule from '../components/EventSchedule'
import HoursInput from '../components/HoursInput'
import CoverField from '../components/CoverField'
import RichTextEditor from '../components/RichTextEditor'
import { COVER_EVENT } from '../components/media/editorNodes'
import { uploadTracker } from '../lib/images'
import { bodyImages } from '../lib/gallery'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import type { Audience, Category, Post, SignupMode } from '../lib/types'
import { isDated } from '../lib/types'
import { slugify } from '../lib/format'
import { isColorKey, type EventColorKey } from '../lib/eventColors'
import { BLANK_SCHEDULE, applyPreset, fromPost, toPayload, type ScheduleForm } from '../lib/schedule'
import { Notice, PageHeader, Spinner } from '../components/ui'

const BLANK = {
  title: '',
  slug: '',
  summary: '',
  body: '',
  // Events are the overwhelming majority of what gets posted, and they have
  // the most fields to fill in — so they are what the form opens on.
  category: 'event' as Category,
  cover_url: '',
  pinned: false,
  published: false,
  location: '',
  service_hours: '',
  hours_tbd: false,
  capacity: '',
  signup_open: true,
  signup_mode: 'first_come' as SignupMode,
  draw_pool: '',
  color: null as EventColorKey | null,
  calendar_label: '',
  audience: 'everyone' as Audience,
}

export default function PostEditor() {
  const { id } = useParams<{ id: string }>()
  const isNew = !id || id === 'new'
  const { profile } = useAuth()
  const navigate = useNavigate()
  const [params] = useSearchParams()

  // "More options" on the calendar's quick-create card lands here with what
  // was already typed — title, day, start and end — carried over.
  const [form, setForm] = useState(() => {
    if (!isNew) return BLANK
    const title = params.get('title') ?? ''
    const color = params.get('color')
    return {
      ...BLANK,
      title,
      slug: title ? slugify(title) : '',
      location: params.get('location') ?? '',
      summary: params.get('summary') ?? '',
      service_hours: params.get('hours') ?? '',
      capacity: params.get('capacity') ?? '',
      color: isColorKey(color) ? color : null,
      // Quick-create's type and invite carry over too.
      category: params.get('type') === 'meeting' ? ('meeting' as Category) : BLANK.category,
      audience: params.get('audience') === 'officers' ? ('officers' as Audience) : BLANK.audience,
    }
  })
  /** The mode as last saved, so switching away from random selection is still sent. */
  const [savedMode, setSavedMode] = useState<SignupMode>('first_come')
  const [savedTimes, setSavedTimes] = useState(false)
  const [schedule, setSchedule] = useState<ScheduleForm>(() => {
    if (!isNew) return BLANK_SCHEDULE
    const base: ScheduleForm = {
      ...BLANK_SCHEDULE,
      start_date: params.get('date') ?? '',
      start_time: params.get('time') ?? '',
      end_time: params.get('end') ?? '',
      repeat_until: params.get('until') ?? '',
    }
    // Quick-create's repeat choice — a preset id, or "rule" for Custom….
    const repeat = params.get('repeat')
    return repeat && repeat !== 'once' ? applyPreset(base, repeat) : base
  })
  const [slugTouched, setSlugTouched] = useState(false)
  const [loading, setLoading] = useState(!isNew)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (isNew) return
    let cancelled = false

    supabase
      .from('posts')
      .select('*')
      .eq('id', id!)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled) return
        if (error) setError(error.message)
        const p = data as Post | null
        if (p) {
          setForm({
            title: p.title,
            slug: p.slug,
            summary: p.summary ?? '',
            body: p.body,
            category: p.category,
            cover_url: p.cover_url ?? '',
            pinned: p.pinned,
            published: p.published,
            location: p.location ?? '',
            service_hours: p.service_hours != null ? String(p.service_hours) : '',
            hours_tbd: p.hours_tbd,
            capacity: p.capacity != null ? String(p.capacity) : '',
            signup_open: p.signup_open,
            signup_mode: p.signup_mode ?? 'first_come',
            draw_pool: p.draw_pool != null ? String(p.draw_pool) : '',
            color: isColorKey(p.color) ? p.color : null,
            calendar_label: p.calendar_label ?? '',
            audience: p.audience ?? 'everyone',
          })
          setSavedMode(p.signup_mode ?? 'first_come')
          setSavedTimes(p.event_times != null)
          setSchedule(fromPost(p))
          setSlugTouched(true)
        }
        setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [id, isNew])

  // Events and meetings share the calendar fields; only events take
  // sign-ups and award hours. A meeting invites an audience instead.
  const isEvent = form.category === 'event'
  const isMeeting = form.category === 'meeting'
  const dated = isDated(form.category)

  const bodyPhotos = useMemo(() => bodyImages(form.body), [form.body])

  // Photos still uploading hold Save, so a post never goes out with gaps.
  const uploading = useSyncExternalStore(uploadTracker.subscribe, uploadTracker.get) > 0

  // "Use as cover" on a photo inside the body.
  useEffect(() => {
    const onCover = (e: Event) => {
      const url = (e as CustomEvent<string>).detail
      if (url) setForm((f) => ({ ...f, cover_url: url }))
    }
    window.addEventListener(COVER_EVENT, onCover)
    return () => window.removeEventListener(COVER_EVENT, onCover)
  }, [])


  function setTitle(title: string) {
    setForm((f) => ({ ...f, title, slug: slugTouched ? f.slug : slugify(title) }))
  }

  async function save(publish?: boolean) {
    const drawing = isEvent && form.signup_mode === 'draw'
    if (drawing && !(Number(form.capacity) > 0)) {
      setError('Random selection requires a number of spots. Enter Spots, or switch to first come, first served.')
      return
    }
    if (drawing && form.draw_pool && Number(form.draw_pool) < Number(form.capacity)) {
      setError('Entries accepted can’t be fewer than the spots being drawn.')
      return
    }
    setSaving(true)
    setError(null)

    // A news post or notice keeps none of the event columns, so switching an
    // event back to "News article" clears its dates rather than leaving them
    // to haunt the calendar.
    const { event_times, ...dates } = dated
      ? toPayload(schedule)
      : { starts_at: null, ends_at: null, event_dates: null, recurrence_note: null, all_day: false, event_times: null }

    const payload = {
      title: form.title.trim(),
      slug: (form.slug.trim() || slugify(form.title)).toLowerCase(),
      summary: form.summary.trim() || null,
      body: form.body,
      category: form.category,
      cover_url: form.cover_url.trim() || null,
      // Meetings never reach the feed, so there's no home page to pin them to.
      pinned: isMeeting ? false : form.pinned,
      published: publish ?? form.published,
      author_id: profile?.id ?? null,
      ...dates,
      // Sent only when there is something to set or clear, so saving works before migration 015.
      ...(event_times || savedTimes ? { event_times } : {}),
      location: dated ? form.location.trim() || null : null,
      // TBD and a number are mutually exclusive — the database enforces it too.
      service_hours: isEvent && !form.hours_tbd && form.service_hours ? Number(form.service_hours) : null,
      hours_tbd: isEvent && form.hours_tbd,
      capacity: isEvent && form.capacity ? Number(form.capacity) : null,
      signup_open: isEvent ? form.signup_open : true,
      ...(drawing || savedMode === 'draw'
        ? {
            signup_mode: drawing ? 'draw' : 'first_come',
            draw_pool: drawing && form.draw_pool ? Number(form.draw_pool) : null,
          }
        : {}),
      // Colour is a calendar concern, so it travels with events only.
      color: dated ? form.color : null,
      calendar_label: dated ? form.calendar_label.trim() || null : null,
      audience: isMeeting ? form.audience : null,
    }

    const { error } = isNew
      ? await supabase.from('posts').insert(payload)
      : await supabase.from('posts').update(payload).eq('id', id!)

    if (error) {
      // PGRST204 is "I don't know that column". For this form it almost
      // always means a migration has not been run yet, and the raw message
      // ("Could not find the 'color' column of 'posts'") sends people
      // hunting through the app instead of the SQL editor.
      const missing = error.code === 'PGRST204' && /color|calendar_label/.test(error.message)

      const missingDraw = error.code === 'PGRST204' && /signup_mode|draw_pool/.test(error.message)

      setError(
        error.code === '23505'
          ? 'That slug is already taken — pick a different one.'
          : missingDraw
            ? 'The database is missing the random-draw columns. Run supabase/014_signup_draw.sql in the Supabase SQL editor, then reload this page and try again.'
          : missing
            ? 'The database is missing the event-colour columns. Run supabase/006_event_colors.sql in the Supabase SQL editor, then reload this page. (If you just ran it, run NOTIFY pgrst, \'reload schema\'; too — the API caches the schema.)'
            : error.message,
      )
      setSaving(false)
      return
    }

    navigate('/admin')
  }

  if (loading) return <Spinner />

  return (
    <div className="rise">
      <PageHeader
        eyebrow={isNew ? 'New' : 'Editing'}
        title={isNew ? 'New event' : form.title || 'Untitled'}
        subtitle="Events, news, and notices all live here. Switch Type to News or Notice for a post with no date."
        action={
          <button type="button" className="btn btn-ghost" onClick={() => navigate('/admin')}>
            Cancel
          </button>
        }
      />

      {error && (
        <div className="mb-6">
          <Notice tone="error">{error}</Notice>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
        className="grid gap-8 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]"
      >
        <div className="min-w-0 space-y-5">
          <div className="card space-y-5 p-6">
            <div>
              <label className="label" htmlFor="title">Title</label>
              <input
                id="title"
                required
                className="field"
                value={form.title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Fall food drive wraps up with 1,200 cans"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="category">Type</label>
                <select
                  id="category"
                  className="field"
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value as Category })}
                >
                  <option value="event">Event</option>
                  <option value="meeting">Meeting</option>
                  <option value="news">News article</option>
                  <option value="notice">Notice</option>
                </select>
              </div>
              <div>
                <label className="label" htmlFor="slug">URL slug</label>
                <input
                  id="slug"
                  className="field"
                  value={form.slug}
                  onChange={(e) => {
                    setSlugTouched(true)
                    setForm({ ...form, slug: e.target.value })
                  }}
                  placeholder="fall-food-drive"
                />
              </div>
            </div>

            <div>
              <label className="label" htmlFor="summary">Summary</label>
              <input
                id="summary"
                className="field"
                value={form.summary}
                onChange={(e) => setForm({ ...form, summary: e.target.value })}
                placeholder="One sentence for the card and the top of the article."
              />
            </div>

            <CoverField
              value={form.cover_url}
              onChange={(cover_url) => setForm((f) => ({ ...f, cover_url }))}
              photos={bodyPhotos}
            />

            <div>
              <span className="label">Body</span>
              <RichTextEditor
                value={form.body}
                onChange={(html) => setForm((f) => ({ ...f, body: html }))}
                placeholder="Write the story. Use the toolbar for headings, bold, lists, links, photos and galleries."
              />
              <p className="mt-1 text-xs muted">
                Formatting works like a document — select text, then click a button. Ctrl+B, Ctrl+I,
                and Ctrl+U work too. Drop or paste photos straight into the text: one becomes a photo
                you can size and wrap text around, several become a gallery (grid, collage, carousel
                and more). No limit on how many.
              </p>
            </div>
          </div>
        </div>

        <aside className="min-w-0 space-y-5">
          <div className="card space-y-4 p-6">
            <h2 className="label">Publishing</h2>
            <label className="flex items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={form.published}
                onChange={(e) => setForm({ ...form, published: e.target.checked })}
                className="size-4"
              />
              Published (visible to all members)
            </label>
            {isMeeting && (
              <p className="text-xs muted">Meetings show on the Events calendar only, not in News.</p>
            )}
            {!isMeeting && <label className="flex items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={form.pinned}
                onChange={(e) => setForm({ ...form, pinned: e.target.checked })}
                className="size-4"
              />
              Pin to the top of the home page
            </label>}
          </div>

          {isMeeting && (
            <div className="card space-y-3 p-6">
              <h2 className="label">Invite</h2>
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Who’s invited">
                {([
                  { key: 'everyone', label: 'Everyone', hint: 'Every member' },
                  { key: 'officers', label: 'Officers', hint: 'Officers and board only' },
                ] as const).map((o) => (
                  <button
                    key={o.key}
                    type="button"
                    role="radio"
                    aria-checked={form.audience === o.key}
                    onClick={() => setForm({ ...form, audience: o.key })}
                    className={`rounded-xl border px-3 py-2.5 text-left transition ${
                      form.audience === o.key
                        ? 'border-navy-600 bg-navy-600 text-white'
                        : 'border-[var(--line)] hover:border-[var(--line-strong)]'
                    }`}
                  >
                    <span className="block text-sm font-semibold">{o.label}</span>
                    <span className={`block text-xs ${form.audience === o.key ? 'text-white/80' : 'muted'}`}>{o.hint}</span>
                  </button>
                ))}
              </div>
              <p className="text-xs muted">
                No sign-ups: invited members are expected, and can decline if they can’t come.
                {form.audience === 'officers' && ' Members who aren’t invited won’t see it.'}
              </p>
            </div>
          )}

          {dated && (
            <div className="card space-y-4 p-6">
              <h2 className="label">When</h2>
              <EventSchedule value={schedule} onChange={setSchedule} />

              <div className="border-t border-[var(--line)] pt-4">
                <label className="label" htmlFor="location">Location</label>
                <input
                  id="location"
                  className="field"
                  value={form.location}
                  onChange={(e) => setForm({ ...form, location: e.target.value })}
                  placeholder="Community food bank"
                />
              </div>
              {isEvent && (
                <>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="label" htmlFor="sh">Service hours</label>
                    <HoursInput
                      id="sh"
                      value={form.hours_tbd ? '' : form.service_hours}
                      disabled={form.hours_tbd}
                      placeholder={form.hours_tbd ? 'TBD' : 'None'}
                      onChange={(service_hours) => setForm({ ...form, service_hours })}
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="cap">{form.signup_mode === 'draw' ? 'Spots' : 'Capacity'}</label>
                    <input
                      id="cap"
                      type="number"
                      min="1"
                      className="field"
                      value={form.capacity}
                      onChange={(e) => setForm({ ...form, capacity: e.target.value })}
                      placeholder={form.signup_mode === 'draw' ? 'Required' : 'No limit'}
                    />
                  </div>
                </div>
                <div>
                  <span className="label">How spots are filled</span>
                  <div className="grid grid-cols-2 gap-2">
                    {([
                      ['first_come', 'First come, first served', 'Members are confirmed when they sign up.'],
                      ['draw', 'Random selection', 'Members enter; officers select at random.'],
                    ] as const).map(([value, title, hint]) => (
                      <label
                        key={value}
                        className={`cursor-pointer rounded-xl border px-3 py-2 text-sm transition ${
                          form.signup_mode === value
                            ? 'border-transparent bg-navy-100 text-navy-800 dark:bg-navy-700 dark:text-navy-50'
                            : 'border-[var(--line-strong)] hover:bg-[var(--surface-2)]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="signup_mode"
                          className="sr-only"
                          checked={form.signup_mode === value}
                          onChange={() => setForm({ ...form, signup_mode: value })}
                        />
                        <span className="block font-semibold">{title}</span>
                        <span className="block text-xs muted">{hint}</span>
                      </label>
                    ))}
                  </div>
                  {form.signup_mode === 'draw' && (
                    <div className="mt-3 space-y-2">
                      <label className="label" htmlFor="pool">Entries accepted</label>
                      <input
                        id="pool"
                        type="number"
                        min={form.capacity || 1}
                        className="field"
                        value={form.draw_pool}
                        onChange={(e) => setForm({ ...form, draw_pool: e.target.value })}
                        placeholder={
                          Number(form.capacity) > 0 ? `${Number(form.capacity) * 2} (twice the spots)` : 'Twice the spots'
                        }
                      />
                      <p className="text-xs muted">
                        Entries close once this limit is reached. To assign spots, open the event page and run
                        the selection. {form.capacity || 'The'} members are chosen at random; the rest are placed
                        on a ranked waitlist and moved up automatically if a selected member withdraws.
                      </p>
                    </div>
                  )}
                </div>
                <label className="flex items-center gap-3 text-sm">
                  <input
                    type="checkbox"
                    checked={form.hours_tbd}
                    onChange={(e) => setForm({ ...form, hours_tbd: e.target.checked })}
                    className="size-4"
                  />
                  <span>
                    Service hours are TBD
                    <span className="block text-xs muted">
                      Shows “TBD” instead of a number, so members still sign up.
                    </span>
                  </span>
                </label>
                <label className="flex items-center gap-3 text-sm">
                  <input
                    type="checkbox"
                    checked={form.signup_open}
                    onChange={(e) => setForm({ ...form, signup_open: e.target.checked })}
                    className="size-4"
                  />
                  Sign-ups open
                </label>
                </>
              )}

              <div className="border-t border-[var(--line)] pt-4">
                <ColorPicker
                  value={form.color}
                  label={form.calendar_label}
                  onChange={(color) => setForm({ ...form, color })}
                  onLabel={(calendar_label) => setForm({ ...form, calendar_label })}
                />
              </div>
            </div>
          )}

          <div className="flex gap-3">
            <button type="submit" className="btn btn-ghost flex-1" disabled={saving || uploading}>
              {saving ? 'Saving…' : uploading ? 'Uploading photos…' : 'Save'}
            </button>
            <button
              type="button"
              className="btn btn-primary flex-1"
              disabled={saving || uploading}
              onClick={() => void save(true)}
            >
              Save & publish
            </button>
          </div>
        </aside>
      </form>
    </div>
  )
}
