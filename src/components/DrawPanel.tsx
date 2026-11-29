import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import type { EventDraw, EventSignup } from '../lib/types'
import { fillSpots, runDraw, undoDraw, verifyDraw } from '../lib/draw'
import { formatDateTime } from '../lib/format'

/**
 * Officer controls for a draw that hasn't happened yet: how many are in,
 * how many spots the draw fills, and the button. Two clicks, on purpose —
 * a draw is final unless someone undoes it in public.
 */
export function DrawControls({
  postId,
  occursOn,
  capacity,
  rows,
  dateLabel,
  onDrawn,
}: {
  postId: string
  occursOn: string | null
  capacity: number
  rows: EventSignup[]
  /** "Sat, Dec 6" for a series; null for a one-date event. */
  dateLabel: string | null
  onDrawn: (draw: EventDraw) => void
}) {
  const [arming, setArming] = useState(false)
  const [notify, setNotify] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const held = rows.filter((r) => r.status === 'going').length
  const entered = rows.filter((r) => r.status === 'entered').length
  const spots = Math.max(0, capacity - held)
  const everyone = entered <= spots
  const alternates = Math.max(0, entered - spots)

  async function draw() {
    setBusy(true)
    setError(null)
    const { draw, error } = await runDraw(postId, occursOn, notify)
    setBusy(false)
    setArming(false)
    if (error) {
      setError(error.message)
      return
    }
    if (draw) onDrawn(draw)
  }

  return (
    <div className="mt-5 rounded-xl border border-dashed border-gold-400/70 bg-gold-400/5 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="label mb-0">Officers · random selection{dateLabel ? ` for ${dateLabel}` : ''}</p>
          <p className="mt-1 text-sm">
            <b>{entered}</b> {entered === 1 ? 'entry' : 'entries'} for <b>{spots}</b> {spots === 1 ? 'spot' : 'spots'}
            {held > 0 && (
              <span className="muted">
                {' '}
                ({held} of {capacity} reserved by officers)
              </span>
            )}
            .
          </p>
          <p className="mt-0.5 text-xs muted">
            {entered === 0
              ? 'No entries yet.'
              : everyone
                ? 'There are enough spots for every entrant. All will be confirmed.'
                : `${spots} will be selected at random. The remaining ${alternates} will be placed on a ranked waitlist.`}
          </p>
        </div>

        {!arming ? (
          <button
            type="button"
            className="btn btn-primary py-1.5 text-sm"
            disabled={entered === 0 || busy}
            onClick={() => setArming(true)}
          >
            {everyone && entered > 0 ? `Confirm all ${entered}` : `Select ${spots} at random`}
          </button>
        ) : null}
      </div>

      {arming && (
        <div className="mt-4 space-y-3 border-t border-[var(--line)] pt-4">
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4"
              checked={notify}
              onChange={(e) => setNotify(e.target.checked)}
            />
            <span>
              Email results to all entrants
              <span className="block text-xs muted">
                Selected members receive a confirmation; others receive their waitlist position. Results are posted
                on this page either way.
              </span>
            </span>
          </label>
          <p className="text-xs muted">
            The selection is performed by the server and recorded under your name. It can be reversed, but
            members will see that it was redone and the reason given.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary py-1.5 text-sm" disabled={busy} onClick={() => void draw()}>
              {busy ? 'Selecting…' : 'Run selection'}
            </button>
            <button type="button" className="btn btn-ghost py-1.5 text-sm" disabled={busy} onClick={() => setArming(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && <p className="mt-3 text-sm text-red-600 dark:text-red-300">{error}</p>}
    </div>
  )
}

type EmailCounts = { queued: number; sent: number; failed: number }

/**
 * The public record of a draw: who ran it, when, how many were in it, and
 * a check anyone can run that the order came from the seed. Officers also
 * get undo, "fill open spots", and how the emails went.
 */
export function DrawRecord({
  draw,
  voided,
  isAdmin,
  openSpots,
  waiting,
  onChanged,
}: {
  draw: EventDraw | null
  voided: EventDraw[]
  isAdmin: boolean
  /** Spots with nobody in them right now. */
  openSpots: number
  /** Alternates still waiting. */
  waiting: number
  onChanged: () => void
}) {
  const [names, setNames] = useState<Record<string, string>>({})
  const [verified, setVerified] = useState<boolean | null | undefined>(undefined)
  const [emails, setEmails] = useState<EmailCounts | null>(null)
  const [undoing, setUndoing] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Names for the drawn order and for who ran / undid each draw.
  const ids = [
    ...(draw?.entrants ?? []),
    ...[draw, ...voided].flatMap((d) => (d ? [d.drawn_by, d.voided_by] : [])),
  ].filter((x): x is string => Boolean(x))
  const idKey = Array.from(new Set(ids)).sort().join(',')

  useEffect(() => {
    if (!idKey) return
    let live = true
    void supabase
      .from('profiles')
      .select('id, full_name')
      .in('id', idKey.split(','))
      .then(({ data }) => {
        if (!live) return
        const map: Record<string, string> = {}
        for (const p of (data as { id: string; full_name: string }[] | null) ?? []) map[p.id] = p.full_name
        setNames(map)
      })
    return () => {
      live = false
    }
  }, [idKey])

  useEffect(() => {
    if (!draw) return
    let live = true
    setVerified(undefined)
    void verifyDraw(draw).then((ok) => live && setVerified(ok))
    return () => {
      live = false
    }
  }, [draw])

  useEffect(() => {
    if (!draw || !isAdmin) return
    let live = true
    let q = supabase.from('draw_emails').select('status').eq('post_id', draw.post_id)
    q = draw.occurs_on ? q.eq('occurs_on', draw.occurs_on) : q.is('occurs_on', null)
    void q.then(({ data }) => {
      if (!live) return
      const c: EmailCounts = { queued: 0, sent: 0, failed: 0 }
      for (const r of (data as { status: string }[] | null) ?? []) {
        if (r.status === 'queued' || r.status === 'sending') c.queued++
        else if (r.status === 'sent') c.sent++
        else if (r.status === 'failed') c.failed++
      }
      setEmails(c)
    })
    return () => {
      live = false
    }
  }, [draw, isAdmin])

  const who = (id: string | null) => (id ? (names[id] ?? 'an officer') : 'an officer')

  async function undo() {
    if (!draw) return
    setBusy(true)
    setError(null)
    const { error } = await undoDraw(draw.id, reason)
    setBusy(false)
    if (error) {
      setError(error.message)
      return
    }
    setUndoing(false)
    setReason('')
    onChanged()
  }

  async function fill() {
    if (!draw) return
    setBusy(true)
    setError(null)
    const { error } = await fillSpots(draw.post_id, draw.occurs_on)
    setBusy(false)
    if (error) setError(error.message)
    onChanged()
  }

  if (!draw && voided.length === 0) return null

  return (
    <div className="mt-5 space-y-3">
      {voided.map((v) => (
        <p key={v.id} className="rounded-xl bg-[var(--surface-2)] px-4 py-2 text-xs muted">
          A previous selection ({formatDateTime(v.drawn_at)}) was reversed by {who(v.voided_by)}
          {v.void_reason ? `. Reason: ${v.void_reason}` : '.'}
        </p>
      ))}

      {draw && (
        <div className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">
          <p>
            Selected at random by <b>{who(draw.drawn_by)}</b> on {formatDateTime(draw.drawn_at)}
          </p>
          <p className="mt-0.5 text-xs muted">
            {draw.entrants.length} {draw.entrants.length === 1 ? 'entry' : 'entries'} for{' '}
            {draw.capacity - draw.guaranteed} {draw.capacity - draw.guaranteed === 1 ? 'spot' : 'spots'}
            {draw.guaranteed > 0 && ` (${draw.guaranteed} reserved by officers beforehand)`}
            {verified === true && (
              <span className="ml-1 font-semibold text-emerald-700 dark:text-emerald-300">· Verified</span>
            )}
            {verified === false && (
              <span className="ml-1 font-semibold text-red-600 dark:text-red-300">· Verification failed</span>
            )}
          </p>

          <details className="mt-2 text-xs">
            <summary className="cursor-pointer font-semibold text-navy-600 dark:text-navy-200">
              How the selection works
            </summary>
            <div className="mt-2 space-y-2 muted">
              <p>
                No one chooses by hand. When an officer runs the selection, the server generates a random seed
                and orders every entrant by <code>sha256(seed + ":" + member id)</code>, lowest first. The first{' '}
                {draw.picked} received spots; the rest form the waitlist in that order.
              </p>
              <p>
                Each date can be selected once. Any reversal is recorded with the officer’s name and reason and
                shown on this page. Your browser has independently recomputed the order from the seed
                {verified === true ? ', and it matches.' : verified === false ? ', and it does not match.' : '.'}
              </p>
              <p className="break-all">
                Seed: <code>{draw.seed}</code>
              </p>
              <ol className="list-decimal space-y-0.5 pl-5">
                {draw.entrants.map((id, i) => (
                  <li key={id}>
                    {names[id] ?? 'Member'}
                    {i < draw.picked ? ' · selected' : ` · waitlist ${i - draw.picked + 1}`}
                  </li>
                ))}
              </ol>
            </div>
          </details>

          {isAdmin && (
            <div className="mt-3 border-t border-[var(--line)] pt-3">
              {emails && (
                <p className="text-xs muted">
                  Email:{' '}
                  {!draw.notify
                    ? 'results were not emailed.'
                    : [
                        emails.sent && `${emails.sent} sent`,
                        emails.queued && `${emails.queued} pending (sent within a minute)`,
                        emails.failed && `${emails.failed} failed`,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'none.'}
                </p>
              )}

              <div className="mt-2 flex flex-wrap gap-2">
                {openSpots > 0 && waiting > 0 && (
                  <button type="button" className="btn btn-primary py-1 text-xs" disabled={busy} onClick={() => void fill()}>
                    Fill {Math.min(openSpots, waiting)} open {Math.min(openSpots, waiting) === 1 ? 'spot' : 'spots'} from the waitlist
                  </button>
                )}
                {!undoing && (
                  <button type="button" className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={() => setUndoing(true)}>
                    Reverse selection
                  </button>
                )}
              </div>

              {undoing && (
                <div className="mt-3 space-y-2">
                  <label className="label" htmlFor={`undo-${draw.id}`}>Reason (visible to members)</label>
                  <input
                    id={`undo-${draw.id}`}
                    className="field"
                    maxLength={500}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Selection was run for the wrong date"
                  />
                  <p className="text-xs muted">
                    All entrants return to the pool. Emails that have already been sent cannot be recalled, so
                    notify affected members directly.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="btn btn-primary py-1 text-xs"
                      disabled={busy || !reason.trim()}
                      onClick={() => void undo()}
                    >
                      {busy ? 'Reversing…' : 'Reverse selection'}
                    </button>
                    <button type="button" className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={() => setUndoing(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {error && <p className="mt-2 text-xs text-red-600 dark:text-red-300">{error}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
