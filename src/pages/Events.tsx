import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { loadAbsences, toggleDecline } from '../lib/absence'
import { useAuth } from '../context/AuthContext'
import type { Post } from '../lib/types'
import { addSignup, distinctMembers, removeSignup, signupKey, type SignupRow } from '../lib/rsvp'
import { loadDraws } from '../lib/draw'
import { Notice, Spinner } from '../components/ui'
import EventCalendar from '../components/EventCalendar'
import type { CalendarEvent } from '../components/EventCalendar'

/**
 * The calendar page.
 *
 * Deliberately thin: it loads events and sign-ups and hands both to the
 * calendar. The list view that used to live here is now the calendar's
 * own Schedule view, so there is one place events are rendered and one
 * set of filters that applies to all of them.
 */
export default function Events() {
  const { profile, isAdmin } = useAuth()
  const [rows, setRows] = useState<CalendarEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [eventsRes, signupsRes, absRes, drawsRes] = await Promise.all([
      supabase
        .from('posts')
        .select('*')
        .eq('published', true)
        .in('category', ['event', 'meeting'])
        .order('starts_at', { ascending: true }),
      // '*' so this still works on a database without 014's draw_rank column.
      supabase.from('event_signups').select('*'),
      loadAbsences(),
      loadDraws(),
    ])

    if (eventsRes.error) setError(eventsRes.error.message)

    const signups =
      (signupsRes.data as (SignupRow & { post_id: string })[]) ?? []
    const events = (eventsRes.data as Post[]) ?? []

    setRows(
      events.map((e) => {
        const mine = signups.filter((s) => s.post_id === e.id)
        return {
          ...e,
          // A member down for five dates of a series is still one member going.
          going: distinctMembers(mine),
          mine: mine.some((s) => s.user_id === profile?.id),
          signups: mine,
          absences: absRes.rows.filter((a) => a.post_id === e.id),
          draws: drawsRes.rows.filter((d) => d.post_id === e.id),
        }
      }),
    )
    setLoading(false)
  }, [profile?.id])

  useEffect(() => {
    void load()
  }, [load])

  /**
   * RSVP straight from the calendar, so signing up never costs a page
   * load. `day` is the occurrence that was clicked; for a series it
   * decides which date the sign-up is for, and is ignored for a one-date
   * event.
   */
  const toggleRsvp = useCallback(
    async (event: CalendarEvent, day: Date | null) => {
      if (!profile) return
      setBusyId(event.id)
      setError(null)

      const key = signupKey(event, day)

      // A meeting's Yes / No is "not declined" / "declined".
      if (event.category === 'meeting') {
        const mine = event.absences.find((a) => a.user_id === profile.id && a.occurs_on === key)
        const { error } = await toggleDecline(event.id, profile.id, key, mine)
        if (error) setError(error.message)
        await load()
        setBusyId(null)
        return
      }

      const has = event.signups.some((s) => s.user_id === profile.id && s.occurs_on === key)

      const { error } = has
        ? await removeSignup(event.id, profile.id, key)
        : await addSignup(event.id, profile.id, key)

      if (error) setError(error.message)
      await load()
      setBusyId(null)
    },
    [profile, load],
  )

  return (
    // Full-bleed, full-height, like Google Calendar: the layout drops its
    // padding and footer on this route (see Layout).
    <div className="relative h-full">
      {error && (
        <div className="absolute inset-x-0 top-16 z-20 mx-auto w-fit max-w-[90%]">
          <Notice tone="error">{error}</Notice>
        </div>
      )}

      {loading ? (
        <Spinner />
      ) : (
        <EventCalendar
          events={rows}
          onRsvp={toggleRsvp}
          busyId={busyId}
          isAdmin={isAdmin}
          userId={profile?.id ?? null}
          onCreated={() => void load()}
        />
      )}
    </div>
  )
}
