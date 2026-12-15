import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import type { EventAbsence, EventDraw, EventSignup, Post } from '../lib/types'
import { isDraw, liveDraw, loadDraws, poolSize, tally, voidedDraws } from '../lib/draw'
import { DrawControls, DrawRecord } from '../components/DrawPanel'
import { AUDIENCE_LABEL, isDated } from '../lib/types'
import { KIND_LABEL, absencesOn, loadAbsences, toggleDecline } from '../lib/absence'
import AbsenceList from '../components/AbsenceList'
import {
  dayKey,
  formatDate,
  formatOccurrence,
  formatServiceHours,
  formatTime,
  formatTimeRange,
  fromDayKey,
  hasEnded,
  isRecurring,
  nextOccurrence,
  occurrenceEnded,
  occurrences,
} from '../lib/format'
import {
  addRemainingDates,
  addSignup,
  datesFor,
  distinctMembers,
  officerAddSignup,
  removeAllSignups,
  removeSignup,
} from '../lib/rsvp'
import AddMemberPicker from '../components/AddMemberPicker'
import { renderBody } from '../lib/markdown'
import CoverImage from '../components/CoverImage'
import RichBody from '../components/media/RichBody'
import Lightbox from '../components/media/Lightbox'
import { bodyImages, splitFocus } from '../lib/gallery'
import { Avatar, CategoryBadge, EmptyState, Notice, Spinner } from '../components/ui'
import { colorLabel, colorOf } from '../lib/eventColors'

export default function PostDetail() {
  const { slug } = useParams<{ slug: string }>()
  const { profile, isAdmin } = useAuth()
  const [post, setPost] = useState<Post | null>(null)
  /** Which date of a series is on screen. Null = "whichever is next up". */
  const [pickedDate, setPickedDate] = useState<string | null>(null)
  const [showPast, setShowPast] = useState(false)
  const [signups, setSignups] = useState<EventSignup[]>([])
  /** Random draws for this event, live and undone (014). */
  const [draws, setDraws] = useState<EventDraw[]>([])
  /** The draw just run on this screen, so its names can be revealed in turn. */
  const [revealId, setRevealId] = useState<string | null>(null)
  /** Officers get everyone's; members only their own (RLS). */
  const [absences, setAbsences] = useState<EventAbsence[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // "I can't go" in a reminder email lands here as ?cantgo=1&date=YYYY-MM-DD.
  const [params, setParams] = useSearchParams()
  const cantGo = params.get('cantgo') === '1'
  const cantGoDate = params.get('date')
  const [cancelledFromEmail, setCancelledFromEmail] = useState(false)
  useEffect(() => {
    if (cantGo && cantGoDate) setPickedDate(cantGoDate)
  }, [cantGo, cantGoDate])
  function dismissCantGo() {
    const next = new URLSearchParams(params)
    next.delete('cantgo')
    next.delete('date')
    setParams(next, { replace: true })
  }

  const loadSignups = useCallback(async (postId: string) => {
    const { data } = await supabase
      .from('event_signups')
      .select('*, profile:profiles!user_id(id, full_name, avatar_url, grade)')
      .eq('post_id', postId)
      .order('created_at', { ascending: true })
    setSignups((data as EventSignup[]) ?? [])
  }, [])

  const reloadDraws = useCallback(async (postId: string) => {
    const { rows } = await loadDraws(postId)
    setDraws(rows)
  }, [])

  useEffect(() => {
    let cancelled = false
    if (!slug) return

    async function load() {
      const { data, error } = await supabase
        .from('posts')
        .select('*, author:profiles!author_id(id, full_name, avatar_url, title)')
        .eq('slug', slug!)
        .maybeSingle()

      if (cancelled) return
      if (error) setError(error.message)
      const found = data as Post | null
      setPost(found)
      setLoading(false)
      if (found?.category === 'event') {
        await loadSignups(found.id)
        if (found.signup_mode === 'draw') await reloadDraws(found.id)
      }
      if (isDated(found?.category)) {
        const abs = await loadAbsences(found!.id)
        if (!cancelled) setAbsences(abs.rows)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [slug, loadSignups, reloadDraws])

  const html = useMemo(() => (post ? renderBody(post.body) : ''), [post])
  const photoCount = useMemo(() => bodyImages(html).length, [html])
  const [coverOpen, setCoverOpen] = useState(false)

  /**
   * Toggle one date of a series, or the whole event when it only has one date
   * (`key` null). Everything the member clicks routes through here.
   */
  async function toggleRsvp(key: string | null) {
    if (!post || !profile) return
    setBusy(true)
    setError(null)

    const has = signups.some((s) => s.user_id === profile.id && s.occurs_on === key)
    const { error } = has
      ? await removeSignup(post.id, profile.id, key)
      : await addSignup(post.id, profile.id, key)

    if (error) setError(error.message)
    await loadSignups(post.id)
    setBusy(false)
  }

  /** Officers: put someone on the date on screen, whatever its state. */
  async function officerAdd(userId: string, key: string | null) {
    if (!post || !profile) return
    setBusy(true)
    setError(null)
    const { error } = await officerAddSignup(post.id, userId, key, profile.id)
    if (error) setError(error.message)
    await loadSignups(post.id)
    setBusy(false)
  }

  /** Officers: take someone off the date on screen. */
  async function officerRemove(userId: string, name: string, key: string | null) {
    if (!post) return
    if (!window.confirm(`Remove ${name} from this ${isRecurring(post) ? 'date' : 'event'}?`)) return
    setBusy(true)
    setError(null)
    const { error } = await removeSignup(post.id, userId, key)
    if (error) setError(error.message)
    await loadSignups(post.id)
    setBusy(false)
  }

  /** After a draw is run, undone, or alternates moved up. */
  async function refreshDraw(fresh?: EventDraw) {
    if (!post) return
    if (fresh) setRevealId(fresh.id)
    await Promise.all([loadSignups(post.id), reloadDraws(post.id)])
  }

  /** Meetings: decline the date on screen, or take it back. */
  async function decline(key: string | null, existing: EventAbsence | undefined) {
    if (!post || !profile) return
    setBusy(true)
    setError(null)
    const { error } = await toggleDecline(post.id, profile.id, key, existing)
    if (error) setError(error.message)
    const abs = await loadAbsences(post.id)
    setAbsences(abs.rows)
    setBusy(false)
  }

  async function selectAllDates() {
    if (!post || !profile) return
    setBusy(true)
    setError(null)
    const { error } = await addRemainingDates(post, profile.id, signups)
    if (error) setError(error.message)
    await loadSignups(post.id)
    setBusy(false)
  }

  async function clearMyDates() {
    if (!post || !profile) return
    setBusy(true)
    setError(null)
    const { error } = await removeAllSignups(post.id, profile.id)
    if (error) setError(error.message)
    await loadSignups(post.id)
    setBusy(false)
  }

  if (loading) return <Spinner />
  if (!post) {
    return (
      <EmptyState icon="🕳️" title="That post doesn’t exist">
        It may have been unpublished. <Link to="/news" className="underline">Back to the feed</Link>.
      </EmptyState>
    )
  }

  const isEvent = isDated(post.category)
  // A meeting shares the event layout, minus sign-ups: you're invited.
  const meeting = post.category === 'meeting'
  const dates = occurrences(post)
  const series = isRecurring(post)
  // For a series, the next date still to come; once it's over, the last one.
  const when = nextOccurrence(post) ?? dates[dates.length - 1] ?? null
  const hours = formatServiceHours(post)
  const myDates = profile ? datesFor(signups, profile.id) : 0

  // ---- the date on screen -------------------------------------------
  // Everything below — the spots bar, the roster, the button — describes
  // this one date. A single-date event has exactly one, so the same code
  // path draws both and there is no second layout to keep in sync.
  const shownDate = series
    ? (dates.find((d) => dayKey(d) === pickedDate) ?? when)
    : when
  const shownKey = series && shownDate ? dayKey(shownDate) : null

  const dateRows = series ? signups.filter((s) => s.occurs_on === shownKey) : signups
  const counts = tally(dateRows)
  const dateGoing = counts.going
  const myRow = dateRows.find((s) => s.user_id === profile?.id)
  const dateMine = Boolean(myRow)

  // ---- random draw (014) --------------------------------------------
  // Before the draw the bar measures the pool; after it, the spots.
  const drawMode = isDraw(post)
  const draw = drawMode ? liveDraw(draws, post.id, shownKey) : null
  const pastDraws = drawMode ? voidedDraws(draws, post.id, shownKey) : []
  const preDraw = drawMode && !draw
  const pool = poolSize(post)
  const poolFilled = counts.going + counts.entered
  const alternates = dateRows
    .filter((s) => s.status === 'waitlist')
    .sort((a, b) => (a.draw_rank ?? 1e9) - (b.draw_rank ?? 1e9))
  const myAlt = myRow?.status === 'waitlist' ? alternates.findIndex((s) => s.id === myRow.id) + 1 : 0
  const revealing = Boolean(draw && revealId === draw.id)
  const dateAbsences = absencesOn(post, absences, shownDate)
  const myAbsence = dateAbsences.find((a) => a.user_id === profile?.id)
  const absentHref = `/absent?event=${post.slug}${shownKey ? `&date=${shownKey}` : ''}`

  // Capacity is per date for a series: twenty spots means twenty at each
  // session, not twenty people spread across the term.
  // A drawn event is never "full" to join: past capacity you join the
  // waitlist. Before the draw, the pool is what fills up.
  const dateFull = preDraw
    ? poolFilled >= pool
    : drawMode
      ? false
      : Boolean(post.capacity && dateGoing >= post.capacity)
  const spotsLeft = post.capacity ? Math.max(0, post.capacity - dateGoing) : null
  const pct = preDraw
    ? Math.min(100, (poolFilled / pool) * 100)
    : post.capacity
      ? Math.min(100, (dateGoing / post.capacity) * 100)
      : 0

  // Three independent reasons a member can't join, each with its own message —
  // "closed" for all of them is what made this confusing to debug.
  const ended = series && shownDate ? occurrenceEnded(post, shownDate) : hasEnded(post)
  const closed = !post.signup_open
  const canJoin = post.category === 'event' && !ended && !closed && !dateFull

  const rsvpLabel = busy
    ? 'Saving…'
    : dateMine
      ? myRow?.status === 'entered'
        ? 'Withdraw my entry'
        : myRow?.status === 'waitlist'
          ? 'Leave the waitlist'
          : drawMode
            ? 'Release my spot'
            : 'Cancel my spot'
      : ended
        ? series
          ? 'This date has passed'
          : 'This event has passed'
        : closed
          ? 'Sign-ups are closed'
          : dateFull
            ? preDraw
              ? 'Entries are closed'
              : series
                ? 'This date is full'
                : 'Event is full'
            : preDraw
              ? 'Submit an entry'
              : drawMode
                ? spotsLeft
                  ? 'Claim an open spot'
                  : 'Join the waitlist'
                : "I'm going"

  // The "I can't go" card. A series cancels just the emailed date.
  const cantGoKey = series ? cantGoDate : null
  const cantGoMine = signups.some((s) => s.user_id === profile?.id && s.occurs_on === cantGoKey)
  const cantGoWhen = formatOccurrence(
    cantGoKey ? fromDayKey(cantGoKey) : when,
    post.all_day,
  )
  async function cancelFromEmail() {
    await toggleRsvp(cantGoKey)
    setCancelledFromEmail(true)
  }

  /** One person on the roster. `order` staggers the reveal right after a draw. */
  const chip = (s: EventSignup, order?: number, tag?: string) => (
    <li
      key={s.id}
      style={revealing && order !== undefined ? { animationDelay: `${order * 220}ms` } : undefined}
      className={`${revealing && order !== undefined ? 'rise ' : ''}flex items-center rounded-full border border-[var(--line)] bg-[var(--card)] text-sm transition hover:border-navy-300`}
    >
      <Link
        to={`/members/${s.user_id}`}
        className={`flex items-center gap-2 py-1 pl-1 ${isAdmin ? 'pr-1.5' : 'pr-3'}`}
        title={s.added_by ? 'Added by an officer' : undefined}
      >
        <Avatar
          name={s.profile?.full_name ?? '?'}
          url={s.profile?.avatar_url}
          size={24}
        />
        {s.profile?.full_name ?? 'Member'}
        {s.user_id === profile?.id && (
          <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
            you
          </span>
        )}
        {tag && (
          <span className="text-[10px] font-semibold uppercase tracking-wide muted">{tag}</span>
        )}
        {isAdmin && s.added_by && (
          <span className="text-[10px] font-semibold uppercase tracking-wide muted">added</span>
        )}
      </Link>
      {isAdmin && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void officerRemove(s.user_id, s.profile?.full_name ?? 'this member', shownKey)}
          aria-label={`Remove ${s.profile?.full_name ?? 'member'}`}
          className="mr-1 grid size-6 place-items-center rounded-full muted transition hover:bg-red-500/10 hover:text-red-600"
        >
          ×
        </button>
      )}
    </li>
  )

  // ---- series list ---------------------------------------------------
  const mineOn = (key: string) => signups.some((s) => s.user_id === profile?.id && s.occurs_on === key)
  const upcomingDates = dates.filter((d) => !occurrenceEnded(post, d))
  // Past dates fold away unless they're all there is, or one is open.
  const foldPast = !showPast && upcomingDates.length > 0
  const listedDates = foldPast
    ? dates.filter((d) => !occurrenceEnded(post, d) || dayKey(d) === shownKey)
    : dates
  const hiddenPast = foldPast ? dates.length - listedDates.length : 0
  const ranges = new Set(dates.map((d) => formatTimeRange(post, d)))
  const sharedTime = ranges.size === 1 ? [...ranges][0] : 'Times vary'

  /** Everything about the date on screen: spots, the button, who's coming. */
  const panel = (
    <>
      {meeting ? (
        <div>
          {ended ? (
            <p className="text-sm muted">This {series ? 'date' : 'meeting'} has already happened.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm font-medium">Coming?</span>
              <button
                type="button"
                className={`btn ${myAbsence?.kind === 'absent' ? 'btn-ghost' : 'btn-primary'}`}
                disabled={busy || myAbsence?.kind !== 'absent'}
                onClick={() => void decline(shownKey, myAbsence)}
              >
                Yes
              </button>
              <button
                type="button"
                className={`btn ${myAbsence?.kind === 'absent' ? 'btn-primary' : 'btn-ghost'}`}
                disabled={busy || myAbsence?.kind === 'absent'}
                onClick={() => void decline(shownKey, myAbsence)}
              >
                Can’t make it
              </button>
              {myAbsence?.kind !== 'absent' && (
                <Link to={absentHref} className="text-sm muted underline">
                  {myAbsence?.kind === 'late'
                    ? `You said: late${myAbsence.arrives ? ` (${myAbsence.arrives})` : ''}`
                    : 'Running late?'}
                </Link>
              )}
              {myAbsence?.kind === 'absent' && (
                <Link to={absentHref} className="text-sm muted underline">Add a reason</Link>
              )}
            </div>
          )}
        </div>
      ) : (
      <>
      {/* How full this date is — the nudge to sign up. */}
      <div>
        {preDraw ? (
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium">
            {poolFilled} {poolFilled === 1 ? 'entry' : 'entries'} received
          </span>
          <span className={dateFull ? 'muted' : 'font-semibold text-gold-600 dark:text-gold-300'}>
            {poolFilled} of {pool}
            {dateFull ? ' · entries closed' : ` · ${post.capacity} will be selected`}
          </span>
        </div>
        ) : (
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium">
            {dateGoing} {dateGoing === 1 ? 'member' : 'members'} going
            {drawMode && alternates.length > 0 && (
              <span className="font-normal muted"> · {alternates.length} on the waitlist</span>
            )}
          </span>
          {spotsLeft !== null && (
            <span
              className={
                spotsLeft === 0 ? 'muted' : 'font-semibold text-gold-600 dark:text-gold-300'
              }
            >
              {dateGoing} of {post.capacity} spots
              {spotsLeft === 0 ? ' · full' : ` · ${spotsLeft} left`}
            </span>
          )}
        </div>
        )}
        {post.capacity ? (
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--line)]">
            <div
              className={`h-full rounded-full transition-[width] ${
                spotsLeft === 0 ? 'bg-navy-400' : 'bg-gold-400'
              }`}
              style={{ width: `${Math.max(pct, 3)}%` }}
            />
          </div>
        ) : null}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void toggleRsvp(shownKey)}
          disabled={busy || (!canJoin && !dateMine)}
          className={`btn ${dateMine ? 'btn-ghost' : 'btn-primary'}`}
        >
          {rsvpLabel}
        </button>

        {myAbsence ? (
          <span className="text-sm muted">
            You told officers: {KIND_LABEL[myAbsence.kind].toLowerCase()}
            {myAbsence.arrives ? ` (${myAbsence.arrives})` : ''} ·{' '}
            <Link to={absentHref} className="font-semibold underline">Change</Link>
          </span>
        ) : myRow?.status === 'entered' ? (
          <span className="text-sm muted">
            Your entry has been received. {post.capacity} {post.capacity === 1 ? 'member' : 'members'} will be
            selected at random. Results will be posted on this page and sent by email.
          </span>
        ) : myRow?.status === 'waitlist' ? (
          <span className="text-sm muted">
            {myAlt > 0 ? (
              <>You are <b className="text-[var(--ink)]">number {myAlt}</b> on the waitlist. </>
            ) : (
              <>You are on the waitlist. </>
            )}
            If a spot becomes available, it will be assigned to you automatically and you will be notified by email.
          </span>
        ) : dateMine ? (
          <span className="text-sm text-emerald-700 dark:text-emerald-300">
            {drawMode && myRow?.draw_rank != null
              ? myRow.promoted_at
                ? 'A spot became available and has been assigned to you. '
                : 'You have been selected for this event. '
              : 'You’re signed up. '}
            See you there.{' '}
            {!ended && (
              <Link to={absentHref} className="muted underline">Can’t make it?</Link>
            )}
          </span>
        ) : (
          !canJoin && (
            <span className="text-sm muted">
              {ended
                ? series
                  ? 'This date has already happened.'
                  : 'Sign-ups end once the event is over.'
                : closed
                  ? 'An officer has closed sign-ups for this event.'
                  : preDraw
                    ? 'The entry limit has been reached.'
                    : 'Every spot has been taken.'}
            </span>
          )
        )}
      </div>

      {/* Officers: run the draw for the date on screen. */}
      {isAdmin && preDraw && !ended && (
        <DrawControls
          postId={post.id}
          occursOn={shownKey}
          capacity={post.capacity!}
          rows={dateRows}
          dateLabel={
            series && shownDate
              ? shownDate.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
              : null
          }
          onDrawn={(d) => void refreshDraw(d)}
        />
      )}

      {/* Exactly who is coming on the date above. */}
      <div className="mt-5 border-t border-[var(--line)] pt-4">
        <p className="label">
          {preDraw ? 'Entrants' : drawMode ? 'Selected' : 'Who’s coming'}
        </p>
        {drawMode && !preDraw ? (
          <>
            {counts.going === 0 ? (
              <p className="mt-2 text-sm muted">No spots have been assigned.</p>
            ) : (
              <ul className="mt-3 flex flex-wrap gap-2">
                {dateRows
                  .filter((s) => s.status === 'going')
                  .sort((a, b) => (a.draw_rank ?? 1e9) - (b.draw_rank ?? 1e9))
                  .map((s, i) => chip(s, i, s.promoted_at ? 'from waitlist' : undefined))}
              </ul>
            )}
            {alternates.length > 0 && (
              <>
                <p className="label mt-5">Waitlist, in order</p>
                <ol className="mt-3 flex flex-wrap gap-2">
                  {alternates.map((s, i) => chip(s, counts.going + i, `#${i + 1}`))}
                </ol>
              </>
            )}
          </>
        ) : dateRows.length === 0 ? (
          <p className="mt-2 text-sm muted">
            Nobody yet.
          </p>
        ) : (
          <ul className="mt-3 flex flex-wrap gap-2">
            {dateRows.map((s) => chip(s))}
          </ul>
        )}

        {/* Officers can add anyone, even past capacity, after sign-ups
            close, or once the date is over (for walk-ins). */}
        {isAdmin && (
          <AddMemberPicker
            exclude={new Set(dateRows.map((s) => s.user_id))}
            disabled={busy}
            onPick={(id) => void officerAdd(id, shownKey)}
          />
        )}

        {drawMode && (
          <DrawRecord
            draw={draw}
            voided={pastDraws}
            isAdmin={isAdmin}
            openSpots={spotsLeft ?? 0}
            waiting={alternates.filter((s) => s.draw_rank != null).length}
            onChanged={() => void refreshDraw()}
          />
        )}
      </div>
      </>
      )}

      {isAdmin && dateAbsences.length > 0 && (
        <div className="mt-5 border-t border-[var(--line)] pt-4">
          <p className="label">Not coming / late · officers only</p>
          <div className="mt-3">
            <AbsenceList post={post} rows={dateAbsences} />
          </div>
        </div>
      )}
    </>
  )

  return (
    <article className="rise mx-auto max-w-3xl">
      <Link to={meeting ? '/events' : '/news'} className="text-sm font-semibold muted hover:underline">
        ← Back to the {meeting ? 'calendar' : 'feed'}
      </Link>

      {cantGo && post.category === 'event' && (
        <div className="card mt-6 border-l-4 border-l-gold-400 p-5">
          {cantGoMine ? (
            <>
              <p className="font-semibold">Can’t make it{cantGoWhen ? ` on ${cantGoWhen}` : ''}?</p>
              <p className="mt-1 text-sm muted">
                No worries, it happens. Cancel your spot and it opens up for someone else.
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-primary py-1.5 text-sm"
                  disabled={busy}
                  onClick={() => void cancelFromEmail()}
                >
                  {busy ? 'Cancelling…' : 'Cancel my spot'}
                </button>
                <button type="button" className="btn btn-ghost py-1.5 text-sm" onClick={dismissCantGo}>
                  Actually, I can go
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <p className="flex-1 text-sm">
                {cancelledFromEmail
                  ? 'Done, your spot is cancelled. Thanks for letting us know!'
                  : 'You’re not signed up for this one anymore, so you’re all set.'}
              </p>
              <button type="button" className="btn btn-ghost py-1 text-xs" onClick={dismissCantGo}>
                Close
              </button>
            </div>
          )}
        </div>
      )}

      <header className="mt-6">
        <div className="flex flex-wrap items-center gap-2">
          <CategoryBadge category={post.category} />
          {/* The calendar colour, echoed here so an officer can confirm what
              they set without going back to the grid to hunt for the chip. */}
          {post.category === 'event' && (post.color || post.calendar_label) && (
            <span
              data-ec={colorOf(post)}
              className="ec-soft inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
            >
              <span className="ec-dot size-2 rounded-full" aria-hidden />
              {post.calendar_label?.trim() || colorLabel(colorOf(post))}
            </span>
          )}
          {post.pinned && (
            <span className="text-[11px] font-semibold uppercase tracking-wide text-gold-500 dark:text-gold-300">
              📌 Pinned
            </span>
          )}
          {!post.published && (
            <span className="rounded-full border border-dashed border-[var(--line)] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide muted">
              Draft — only officers can see this
            </span>
          )}
        </div>

        <h1 className="mt-4 font-[family-name:var(--font-display)] text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">
          {post.title}
        </h1>

        {post.summary && <p className="mt-3 text-lg muted">{post.summary}</p>}

        <div className="mt-6 flex flex-wrap items-center gap-3 text-sm muted">
          {post.author && (
            <Link to={`/members/${post.author.id}`} className="flex items-center gap-2 hover:underline">
              <Avatar name={post.author.full_name} url={post.author.avatar_url} size={28} />
              <span className="font-medium text-[var(--ink)]">{post.author.full_name}</span>
            </Link>
          )}
          <span aria-hidden>·</span>
          <time dateTime={post.created_at}>{formatDate(post.created_at)}</time>
          {photoCount > 1 && (
            <>
              <span aria-hidden>·</span>
              <a href="#photos" onClick={(e) => { e.preventDefault(); document.getElementById('photos')?.scrollIntoView({ behavior: 'smooth' }) }} className="font-semibold text-navy-600 hover:underline dark:text-navy-200">
                📷 {photoCount} photos
              </a>
            </>
          )}
          {isAdmin && (
            <>
              <span aria-hidden>·</span>
              <Link to={`/admin/posts/${post.id}`} className="font-semibold text-navy-600 hover:underline dark:text-navy-200">
                Edit
              </Link>
            </>
          )}
        </div>
      </header>

      {post.cover_url && (
        <button
          type="button"
          onClick={() => setCoverOpen(true)}
          className="mt-8 block w-full cursor-zoom-in"
          aria-label="View cover photo full size"
        >
          <CoverImage
            src={post.cover_url}
            ratio={2}
            eager
            className="aspect-[16/10] w-full rounded-2xl border border-[var(--line)] shadow-sm sm:aspect-[2/1]"
          />
        </button>
      )}

      {isEvent && (
        <section className="card mt-8 p-6">
          <dl className="grid gap-5 sm:grid-cols-2">
            <div>
              <dt className="label">When</dt>
              <dd className="font-medium">
                {series ? (
                  <>
                    {post.recurrence_note || `${dates.length} dates`}
                    {sharedTime && <span className="block text-sm font-normal muted">{sharedTime}</span>}
                  </>
                ) : when ? (
                  <>
                    {formatOccurrence(when, post.all_day)}
                    {post.ends_at && !post.all_day && ` – ${formatTime(post.ends_at)}`}
                    {post.all_day && <span className="muted"> · time TBA</span>}
                  </>
                ) : (
                  <span className="muted">Date to be announced</span>
                )}
              </dd>
            </div>
            {post.location && (
              <div>
                <dt className="label">Where</dt>
                <dd className="font-medium">{post.location}</dd>
              </div>
            )}
            {hours ? (
              <div>
                <dt className="label">Service hours</dt>
                <dd className="font-medium">
                  {hours}
                  {post.hours_tbd && <span className="ml-2 text-sm font-normal muted">TBD</span>}
                </dd>
              </div>
            ) : null}
            {meeting ? (
              <div>
                <dt className="label">Invited</dt>
                <dd className="font-medium">{AUDIENCE_LABEL[post.audience ?? 'everyone']}</dd>
              </div>
            ) : series ? (
              <div>
                <dt className="label">Signed up</dt>
                <dd className="font-medium">
                  {distinctMembers(signups)} members
                  {post.capacity ? <span className="font-normal muted"> · {post.capacity} spots per date</span> : null}
                </dd>
              </div>
            ) : (
              <div>
                <dt className="label">Signed up</dt>
                <dd className="font-medium">
                  {preDraw ? (
                    <>
                      {poolFilled} of {pool} entries
                      <span className="block text-sm font-normal muted">{post.capacity} spots, random selection</span>
                    </>
                  ) : (
                    <>
                      {dateGoing}
                      {post.capacity ? ` of ${post.capacity} spots` : ' members'}
                      {drawMode && <span className="block text-sm font-normal muted">Random selection</span>}
                    </>
                  )}
                </dd>
              </div>
            )}
          </dl>

          {error && (
            <div className="mt-5">
              <Notice tone="error">{error}</Notice>
            </div>
          )}

          {series ? (
            <div className="mt-6">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-2">
                <p className="label mb-0">Dates</p>
                {!meeting && profile && (
                  <div className="flex items-center gap-3 text-xs font-semibold">
                    {myDates > 0 && (
                      <span className="text-emerald-700 dark:text-emerald-300">
                        Going to {myDates} of {dates.length}
                      </span>
                    )}
                    {!closed && !drawMode && upcomingDates.some((d) => !mineOn(dayKey(d))) && (
                      <button
                        type="button"
                        className="text-navy-600 hover:underline disabled:opacity-40 dark:text-navy-200"
                        onClick={() => void selectAllDates()}
                        disabled={busy}
                      >
                        All remaining
                      </button>
                    )}
                    {myDates > 0 && (
                      <button
                        type="button"
                        className="muted hover:underline disabled:opacity-40"
                        onClick={() => void clearMyDates()}
                        disabled={busy}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                )}
              </div>

              {hiddenPast > 0 && (
                <button
                  type="button"
                  className="mt-2 text-xs font-semibold muted hover:underline"
                  onClick={() => setShowPast(true)}
                >
                  {hiddenPast} past
                </button>
              )}

              <ul className="divide-y divide-[var(--line)]">
                {listedDates.map((d) => {
                  const key = dayKey(d)
                  const active = key === shownKey
                  const done = occurrenceEnded(post, d)
                  const rows = signups.filter((s) => s.occurs_on === key)
                  const mine = rows.find((s) => s.user_id === profile?.id)
                  const going = tally(rows).going
                  const full = Boolean(post.capacity && going >= post.capacity)
                  const declined =
                    meeting && absences.some((a) => a.user_id === profile?.id && a.kind === 'absent' && a.occurs_on === key)
                  const quickJoin = !meeting && !drawMode && !mine && !done && !closed && !full && Boolean(profile)

                  return (
                    <li key={key} className={done && !active ? 'opacity-55' : ''}>
                      <div className="flex items-center gap-3 py-2.5">
                        <button
                          type="button"
                          aria-expanded={active}
                          onClick={() => setPickedDate(key)}
                          className="grid min-w-0 flex-1 grid-cols-[6.5rem_1fr_auto] items-center gap-3 text-left text-sm"
                        >
                          <span className={active ? 'font-semibold' : 'font-medium'}>
                            {d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
                          </span>
                          <span className="truncate muted">{formatTimeRange(post, d) || 'Time TBA'}</span>
                          {!meeting && (
                            <span className="text-xs tabular-nums muted">
                              {post.capacity ? `${going}/${post.capacity}` : going}
                            </span>
                          )}
                        </button>
                        <span className="w-20 shrink-0 text-right text-xs font-semibold">
                          {quickJoin ? (
                            <button
                              type="button"
                              className="btn btn-primary px-3 py-1 text-xs"
                              disabled={busy}
                              onClick={() => {
                                setPickedDate(key)
                                void toggleRsvp(key)
                              }}
                            >
                              Sign up
                            </button>
                          ) : mine ? (
                            <span className="text-emerald-700 dark:text-emerald-300">
                              {mine.status === 'entered' ? 'Entered' : mine.status === 'waitlist' ? 'Waitlist' : '✓ Going'}
                            </span>
                          ) : declined ? (
                            <span className="muted">✕ Not coming</span>
                          ) : full && !done && !meeting ? (
                            <span className="muted">Full</span>
                          ) : null}
                        </span>
                      </div>
                      {active && <div className="mb-3 rounded-xl bg-[var(--surface)] p-4">{panel}</div>}
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : (
            <div className="mt-6">{panel}</div>
          )}
        </section>
      )}

      <div id="photos" className="scroll-mt-24">
        <RichBody html={html} className="mt-10" />
      </div>
      {coverOpen && post.cover_url && (
        <Lightbox items={[{ src: splitFocus(post.cover_url).src, alt: post.title }]} index={0} onClose={() => setCoverOpen(false)} />
      )}
    </article>
  )
}
