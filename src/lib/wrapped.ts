import { supabase } from './supabase'
import type { Profile } from './types'

/**
 * Key Club Wrapped: one member's year, worked out in the browser from what
 * RLS already lets a member read — their own hours_log, every signup (the
 * club can see who's going), posts, profiles and the member_hours totals.
 */

export type Person = Pick<Profile, 'id' | 'full_name' | 'avatar_url'>

export interface TopEvent {
  title: string
  cover_url: string | null
  times: number
  hours: number
}

export interface WrappedData {
  year: number
  me: Person & { member_since: number }
  hours: number
  /** Share of the club this member out-served, 0-99. Null when they're alone. */
  percentile: number | null
  signedUp: number
  attended: number
  /** Attended signups plus events with hours logged but no signup. */
  eventsServed: number
  tickets: { date: string; title: string }[]
  topEvents: TopEvent[]
  buddy: (Person & { events: number; hours: number }) | null
  /** Approved hours per month, Jan..Dec. */
  months: number[]
  serviceTime: {
    name: [string, string]
    clock: string
    times: number
    loves: string
    /** Share of members whose usual time is the same, 0-100. */
    share: number
  } | null
  chapterHours: number
}

interface SignupRow {
  post_id: string
  user_id: string
  occurs_on: string | null
  status: string
  attended: boolean
}

interface PostRow {
  id: string
  title: string
  cover_url: string | null
  starts_at: string | null
  all_day: boolean
  event_times: Record<string, [string, string]> | null
  service_hours: number | null
}

const round1 = (n: number) => Math.round(n * 10) / 10
const shortDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: '2-digit' })

/** The day an occurrence happens: its own date, or the event's start. */
function occurrenceDate(s: SignupRow, post: PostRow | undefined): Date | null {
  if (s.occurs_on) return new Date(s.occurs_on + 'T00:00:00')
  return post?.starts_at ? new Date(post.starts_at) : null
}

/** Start time in minutes after midnight, or null for all-day / undated. */
function startMinutes(s: SignupRow, post: PostRow | undefined): number | null {
  if (!post || post.all_day) return null
  const own = s.occurs_on && post.event_times?.[s.occurs_on]
  if (own) {
    const [h, m] = own[0].split(':').map(Number)
    return h * 60 + m
  }
  if (!post.starts_at) return null
  const d = new Date(post.starts_at)
  return d.getHours() * 60 + d.getMinutes()
}

type Slot = 'morning' | 'afternoon' | 'evening'
const SLOT: Record<Slot, { name: [string, string]; loves: string }> = {
  morning: { name: ['Morning', 'Person.'], loves: 'mornings' },
  afternoon: { name: ['After-school', 'Hero.'], loves: 'afternoons' },
  evening: { name: ['Night', 'Owl.'], loves: 'evenings' },
}
const slotOf = (min: number): Slot => (min < 12 * 60 ? 'morning' : min < 17 * 60 ? 'afternoon' : 'evening')

function mostCommon<T>(items: T[]): [T, number] | null {
  const counts = new Map<T, number>()
  for (const it of items) counts.set(it, (counts.get(it) ?? 0) + 1)
  let best: [T, number] | null = null
  for (const e of counts) if (!best || e[1] > best[1]) best = e
  return best
}

const clockLabel = (min: number) => {
  const h = Math.floor(min / 60), m = min % 60
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/**
 * Whether a member turned up to one of their signups. Officers rarely tick
 * "attended", but they do log hours: hours on that event that day mean they
 * were there. A recurring event's hours logged on some other day (a typo, a
 * late entry) still count, matched one-to-one against the signups no hours
 * landed on. Hours logged without an event attached count for a signup on
 * the same day.
 */
function attendedBy(hours: { post_id: string | null; served_on: string }[], posts: Map<string, PostRow>) {
  const daysByPost = new Map<string, string[]>()
  const loose = new Map<string, number>() // event-less hours rows per day
  for (const h of hours) {
    if (h.post_id) daysByPost.set(h.post_id, [...(daysByPost.get(h.post_id) ?? []), h.served_on])
    else loose.set(h.served_on, (loose.get(h.served_on) ?? 0) + 1)
  }
  const spare = new Map<string, number>() // hours rows per post not matched to a signup's date
  const seen = new Set<string>()
  return (s: SignupRow, _i: number, all: SignupRow[]) => {
    if (s.attended) return true
    const d = occurrenceDate(s, posts.get(s.post_id))
    const day = d ? dayKey(d) : ''
    const days = daysByPost.get(s.post_id)
    if (days) {
      if (!seen.has(s.post_id)) {
        seen.add(s.post_id)
        const signed = new Set(all.filter(o => o.post_id === s.post_id).map(o => { const od = occurrenceDate(o, posts.get(o.post_id)); return od ? dayKey(od) : '' }))
        spare.set(s.post_id, days.filter(x => !signed.has(x)).length)
      }
      if (days.includes(day)) return true
      const left = spare.get(s.post_id) ?? 0
      if (left > 0) {
        spare.set(s.post_id, left - 1)
        return true
      }
    }
    const l = loose.get(day) ?? 0
    if (l > 0) {
      loose.set(day, l - 1)
      return true
    }
    return false
  }
}

export async function loadWrapped(me: Profile, year: number): Promise<WrappedData> {
  const from = `${year}-01-01`, to = `${year}-12-31`

  const [hoursRes, signupsRes, postsRes, profilesRes, totalsRes] = await Promise.all([
    supabase.from('hours_log').select('post_id, hours, served_on, status').eq('user_id', me.id).neq('status', 'rejected')
      .gte('served_on', from).lte('served_on', to),
    supabase.from('event_signups').select('post_id, user_id, occurs_on, status, attended').eq('status', 'going'),
    supabase.from('posts').select('id, title, cover_url, starts_at, all_day, event_times, service_hours'),
    supabase.from('profiles').select('id, full_name, avatar_url'),
    supabase.from('member_hours').select('user_id, approved_hours'),
  ])
  for (const r of [hoursRes, signupsRes, postsRes, profilesRes, totalsRes]) if (r.error) throw r.error

  type HoursRow = { post_id: string | null; hours: number; served_on: string; status: string }
  const logged = (hoursRes.data ?? []) as HoursRow[]
  // Totals count approved hours only; attendance takes pending ones too.
  const hoursRows = logged.filter(h => h.status === 'approved')
  const posts = new Map((postsRes.data as PostRow[]).map(p => [p.id, p]))
  const people = new Map((profilesRes.data as Person[]).map(p => [p.id, p]))
  const totals = (totalsRes.data ?? []) as { user_id: string; approved_hours: number }[]

  // Only this year's occurrences, and only ones that have already happened.
  const now = new Date()
  const signups = (signupsRes.data as SignupRow[]).filter(s => {
    const d = occurrenceDate(s, posts.get(s.post_id))
    return d && d.getFullYear() === year && d <= now
  })
  const mine = signups.filter(s => s.user_id === me.id)
  const attended = mine.filter(attendedBy(logged, posts))

  // Everything they served at: attended signups, plus events an officer logged
  // hours for that they never signed up to.
  const signedPosts = new Set(mine.map(s => s.post_id))
  const unsigned = new Set(logged.filter(h => h.post_id && !signedPosts.has(h.post_id)).map(h => `${h.post_id}|${h.served_on}`))
  const eventsServed = attended.length + unsigned.size

  // Hours, by month and by event.
  const months = Array<number>(12).fill(0)
  const hoursByPost = new Map<string, number>()
  let hours = 0
  for (const h of hoursRows) {
    const n = Number(h.hours)
    hours += n
    months[new Date(h.served_on + 'T00:00:00').getMonth()] += n
    if (h.post_id) hoursByPost.set(h.post_id, (hoursByPost.get(h.post_id) ?? 0) + n)
  }

  // Percentile against everyone's approved total.
  const myTotal = Number(totals.find(t => t.user_id === me.id)?.approved_hours ?? 0)
  const others = totals.filter(t => t.user_id !== me.id)
  const percentile = others.length
    ? Math.min(99, Math.round((others.filter(t => Number(t.approved_hours) < myTotal).length / others.length) * 100))
    : null

  // Top events: the ones this member turned up to most.
  const byPost = new Map<string, number>()
  for (const s of attended) byPost.set(s.post_id, (byPost.get(s.post_id) ?? 0) + 1)
  for (const k of unsigned) {
    const id = k.slice(0, k.indexOf('|'))
    byPost.set(id, (byPost.get(id) ?? 0) + 1)
  }
  const topEvents: TopEvent[] = [...byPost]
    .map(([id, times]) => {
      const p = posts.get(id)
      return {
        title: p?.title ?? 'An event',
        cover_url: p?.cover_url ?? null,
        times,
        hours: round1(hoursByPost.get(id) ?? (p?.service_hours ?? 0) * times),
      }
    })
    .sort((a, b) => b.times - a.times || b.hours - a.hours)
    .slice(0, 5)

  // Tickets: the first, middle and last event they signed up for.
  const dated = mine
    .map(s => ({ d: occurrenceDate(s, posts.get(s.post_id))!, title: posts.get(s.post_id)?.title ?? 'An event' }))
    .sort((a, b) => +a.d - +b.d)
  const pick = dated.length <= 3 ? dated : [dated[0], dated[Math.floor(dated.length / 2)], dated[dated.length - 1]]
  const tickets = pick.map(t => ({ date: shortDate(t.d), title: t.title }))

  // Buddy: who else was signed up for the occurrences you turned up to.
  // (Their own hours aren't readable here, so going is the best signal.)
  const key = (s: SignupRow) => `${s.post_id}|${s.occurs_on ?? ''}`
  const myOcc = new Set(attended.map(key))
  const together = new Map<string, { events: number; hours: number }>()
  for (const s of signups) {
    if (s.user_id === me.id || !myOcc.has(key(s))) continue
    const t = together.get(s.user_id) ?? { events: 0, hours: 0 }
    t.events += 1
    t.hours += Number(posts.get(s.post_id)?.service_hours ?? 0)
    together.set(s.user_id, t)
  }
  const bestBuddy = [...together].sort((a, b) => b[1].events - a[1].events || b[1].hours - a[1].hours)[0]
  const buddyPerson = bestBuddy && people.get(bestBuddy[0])
  const buddy = buddyPerson
    ? { ...buddyPerson, events: bestBuddy[1].events, hours: round1(bestBuddy[1].hours) }
    : null

  // Service time: morning / afternoon / evening, by when their events start.
  const usualSlot = (rows: SignupRow[]) =>
    mostCommon(rows.map(s => startMinutes(s, posts.get(s.post_id))).filter((m): m is number => m != null).map(slotOf))
  let serviceTime: WrappedData['serviceTime'] = null
  const mySlot = usualSlot(attended)
  if (mySlot) {
    const [slot, times] = mySlot
    const clock = mostCommon(
      attended.map(s => startMinutes(s, posts.get(s.post_id))).filter((m): m is number => m != null && slotOf(m) === slot),
    )!
    const byUser = new Map<string, SignupRow[]>()
    for (const s of signups) byUser.set(s.user_id, [...(byUser.get(s.user_id) ?? []), s])
    const slots = [...byUser.values()].map(usualSlot).filter(Boolean)
    const share = slots.length ? Math.round((slots.filter(x => x![0] === slot).length / slots.length) * 100) : 100
    serviceTime = { ...SLOT[slot], clock: clockLabel(clock[0]), times, share }
  }

  return {
    year,
    me: { id: me.id, full_name: me.full_name, avatar_url: me.avatar_url, member_since: new Date(me.created_at).getFullYear() },
    hours: round1(hours),
    percentile,
    signedUp: mine.length,
    attended: attended.length,
    eventsServed,
    tickets,
    topEvents,
    buddy,
    months: months.map(round1),
    serviceTime,
    chapterHours: Math.round(totals.reduce((n, t) => n + Number(t.approved_hours), 0)),
  }
}

/** Early in the year, Wrapped still means last year. */
export const wrappedYear = () => {
  const now = new Date()
  return now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear()
}

// One build per person per session. The page reads it back instead of
// starting over, and the key in the corner warms it before the transition.
const built = new Map<string, WrappedData>()
const building = new Map<string, Promise<WrappedData>>()

export const cachedWrapped = (id: string, year: number) => built.get(`${id}:${year}`) ?? null

export function getWrapped(me: Profile, year: number): Promise<WrappedData> {
  const key = `${me.id}:${year}`
  const hit = built.get(key)
  if (hit) return Promise.resolve(hit)
  let p = building.get(key)
  if (!p) {
    p = loadWrapped(me, year).then(
      d => {
        built.set(key, d)
        building.delete(key)
        return d
      },
      e => {
        building.delete(key)
        throw e
      },
    )
    building.set(key, p)
  }
  return p
}
