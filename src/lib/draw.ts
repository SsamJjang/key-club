import { supabase } from './supabase'
import type { EventDraw, Post, SignupStatus } from './types'

/**
 * Random draws (supabase/014_signup_draw.sql).
 *
 * The browser never picks anyone. It asks the database to draw, and the
 * database stores a seed and the drawn order. `verifyDraw` recomputes that
 * order here, from the seed, so any member can check nobody edited it.
 */

export function isDraw(post: Pick<Post, 'signup_mode' | 'capacity' | 'category'>) {
  return post.category === 'event' && post.signup_mode === 'draw' && Boolean(post.capacity)
}

/** Entries the pool takes. Default: twice the spots. */
export function poolSize(post: Pick<Post, 'draw_pool' | 'capacity'>) {
  return post.draw_pool ?? (post.capacity ?? 0) * 2
}

type Counted = { status?: SignupStatus | null }

/** Rows written before 014 have no status in some selects; they mean "going". */
export function statusOf(row: Counted): SignupStatus {
  return row.status ?? 'going'
}

export function tally(rows: Counted[]) {
  let going = 0
  let entered = 0
  let waitlist = 0
  for (const r of rows) {
    const s = statusOf(r)
    if (s === 'going') going++
    else if (s === 'entered') entered++
    else waitlist++
  }
  return { going, entered, waitlist }
}

/** Key a draw by its date; '' for a one-date event. */
export function drawKey(occursOn: string | null) {
  return occursOn ?? ''
}

export async function loadDraws(postId?: string) {
  let q = supabase.from('event_draws').select('*').order('drawn_at', { ascending: false })
  if (postId) q = q.eq('post_id', postId)
  const { data, error } = await q
  // Before 014 is run the table doesn't exist; behave as "no draws".
  return { rows: (data as EventDraw[] | null) ?? [], error }
}

/** Live (not undone) draw for one date. */
export function liveDraw(draws: EventDraw[], postId: string, occursOn: string | null) {
  return draws.find((d) => d.post_id === postId && d.occurs_on === occursOn && !d.voided_at) ?? null
}

/** Undone draws for one date, newest first. */
export function voidedDraws(draws: EventDraw[], postId: string, occursOn: string | null) {
  return draws.filter((d) => d.post_id === postId && d.occurs_on === occursOn && d.voided_at)
}

export async function runDraw(postId: string, occursOn: string | null, notify: boolean) {
  const { data, error } = await supabase.rpc('run_draw', {
    p_post_id: postId,
    p_occurs_on: occursOn,
    p_notify: notify,
  })
  return { draw: (data as EventDraw | null) ?? null, error }
}

export async function undoDraw(drawId: string, reason: string) {
  return supabase.rpc('undo_draw', { p_draw_id: drawId, p_reason: reason })
}

export async function fillSpots(postId: string, occursOn: string | null) {
  const { data, error } = await supabase.rpc('fill_spots', { p_post_id: postId, p_occurs_on: occursOn })
  return { promoted: (data as number | null) ?? 0, error }
}

async function sha256Hex(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Recompute the draw from its seed: sort the entrants by
 * sha256(seed + ':' + user_id), smallest first, exactly as the database
 * did. True when the stored order matches.
 */
export async function verifyDraw(draw: Pick<EventDraw, 'seed' | 'entrants'>) {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null
  const hashed = await Promise.all(
    draw.entrants.map(async (id) => ({ id, h: await sha256Hex(`${draw.seed}:${id}`) })),
  )
  hashed.sort((a, b) => (a.h < b.h ? -1 : a.h > b.h ? 1 : 0))
  return hashed.every((x, i) => x.id === draw.entrants[i])
}
