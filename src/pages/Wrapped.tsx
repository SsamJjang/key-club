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

export default function Wrapped() {
  const { profile } = useAuth()
  const navigate = useNavigate()
  const root = useRef<HTMLDivElement>(null)
  const [data, setData] = useState<WrappedData | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!profile) return
    let live = true
    loadWrapped(profile, wrappedYear())
      .then(d => live && setData(d))
      .catch(e => {
        console.error('Could not build Wrapped', e)
        if (live) setError('Couldn’t load your Wrapped. Try again in a bit.')
      })
    return () => { live = false }
  }, [profile])

  useEffect(() => {
    if (!data || !root.current) return
    const close = () => (window.history.length > 1 ? navigate(-1) : navigate('/'))
    return mountStory(root.current, data, close)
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
