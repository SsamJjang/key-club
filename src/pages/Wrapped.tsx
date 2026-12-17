import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { loadWrapped, type WrappedData } from '../lib/wrapped'
import { mountStory } from '../components/wrapped/story'
import '../components/wrapped/wrapped.css'

/** Early in the year, Wrapped still means last year. */
const wrappedYear = () => {
  const now = new Date()
  return now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear()
}

// Kept for the session: leaving Wrapped and coming back picks up where you
// were instead of rebuilding and starting over.
const cache = new Map<string, WrappedData>()
const slideKey = (id: string, year: number) => `kc-wrapped-slide:${id}:${year}`

export default function Wrapped() {
  const { profile } = useAuth()
  const navigate = useNavigate()
  const root = useRef<HTMLDivElement>(null)
  const year = wrappedYear()
  const [data, setData] = useState<WrappedData | null>(() => (profile ? cache.get(`${profile.id}:${year}`) ?? null : null))
  const [error, setError] = useState<string | null>(null)

  // Keyed on the id, not the profile object: a token refresh (switching tabs)
  // hands us a new but identical profile, which used to restart the story.
  const profileRef = useRef(profile)
  profileRef.current = profile
  const id = profile?.id
  useEffect(() => {
    const me = profileRef.current
    if (!id || !me) return
    const hit = cache.get(`${id}:${year}`)
    if (hit) {
      setData(hit)
      return
    }
    let live = true
    loadWrapped(me, year)
      .then(d => {
        cache.set(`${id}:${year}`, d)
        if (live) setData(d)
      })
      .catch(e => {
        console.error('Could not build Wrapped', e)
        if (live) setError('Couldn’t load your Wrapped. Try again in a bit.')
      })
    return () => { live = false }
  }, [id, year])

  useEffect(() => {
    if (!data || !root.current) return
    const close = () => (window.history.length > 1 ? navigate(-1) : navigate('/'))
    const key = slideKey(data.me.id, data.year)
    const start = Number(sessionStorage.getItem(key)) || 0
    return mountStory(root.current, data, close, start, n => sessionStorage.setItem(key, String(n)))
  }, [data, navigate])

  useEffect(() => {
    document.title = `Wrapped ${wrappedYear()} · Key Club`
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  return (
    <div className="kcw" ref={root}>
      {!data && (
        <div className="loading">
          {error ? (
            <p>
              {error}
              <br />
              <a href="/">Back to the site</a>
            </p>
          ) : (
            <p>Wrapping up your year…</p>
          )}
        </div>
      )}
    </div>
  )
}
