import { useState } from 'react'
import type { EventDraw, EventSignup } from '../lib/types'
import { fillSpots, runDraw, undoDraw } from '../lib/draw'

/** Officers: run the random selection for one date. Two clicks, on purpose. */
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

  // Everyone signed up before the selection is an entrant.
  const entered = rows.filter((r) => r.status === 'entered' || r.status === 'going').length
  const spots = capacity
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
          <p className="label mb-0">Random selection{dateLabel ? ` · ${dateLabel}` : ''}</p>
          <p className="mt-1 text-sm">
            {entered} {entered === 1 ? 'entry' : 'entries'} · {spots} {spots === 1 ? 'spot' : 'spots'}
            {alternates > 0 && <span className="muted"> · {alternates} to waitlist</span>}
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
            <span>Email results</span>
          </label>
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

/** Officers only: fill open spots from the waitlist, or reverse the selection. */
export function DrawRecord({
  draw,
  isAdmin,
  openSpots,
  waiting,
  onChanged,
}: {
  draw: EventDraw | null
  isAdmin: boolean
  /** Spots with nobody in them right now. */
  openSpots: number
  /** Alternates still waiting. */
  waiting: number
  onChanged: () => void
}) {
  const [undoing, setUndoing] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!draw || !isAdmin) return null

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

  return (
    <div className="mt-4">
      {undoing ? (
        <div className="flex flex-wrap items-center gap-2">
          <input
            className="field min-w-48 flex-1 py-1.5 text-sm"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason"
            aria-label="Reason"
          />
          <button
            type="button"
            className="btn btn-primary py-1 text-xs"
            disabled={busy || !reason.trim()}
            onClick={() => void undo()}
          >
            {busy ? 'Reversing…' : 'Reverse'}
          </button>
          <button type="button" className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={() => setUndoing(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {openSpots > 0 && waiting > 0 && (
            <button type="button" className="btn btn-primary py-1 text-xs" disabled={busy} onClick={() => void fill()}>
              Fill {Math.min(openSpots, waiting)} from waitlist
            </button>
          )}
          <button type="button" className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={() => setUndoing(true)}>
            Reverse selection
          </button>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-600 dark:text-red-300">{error}</p>}
    </div>
  )
}
