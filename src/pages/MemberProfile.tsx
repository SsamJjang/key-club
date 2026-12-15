import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import type { BoardPosition, MemberFundraisers, MemberHours, Profile, RecordRow } from '../lib/types'
import { formatDate, formatHours, formatPhone, gradeLabel } from '../lib/format'
import {
  Avatar,
  BoardBadge,
  EmptyState,
  FundraiserStatus,
  KindTag,
  RoleBadge,
  Spinner,
  Stat,
} from '../components/ui'

export default function MemberProfile() {
  const { id } = useParams<{ id: string }>()
  const [profile, setProfile] = useState<Profile | null>(null)
  const [hours, setHours] = useState<MemberHours | null>(null)
  const [fundraisers, setFundraisers] = useState<MemberFundraisers | null>(null)
  const [record, setRecord] = useState<RecordRow[]>([])
  const [board, setBoard] = useState<BoardPosition | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    if (!id) return

    Promise.all([
      supabase.from('profiles').select('*').eq('id', id).maybeSingle(),
      supabase.from('member_hours').select('*').eq('user_id', id).maybeSingle(),
      supabase.rpc('member_record', { target: id }),
      supabase.from('board_positions').select('*'),
      supabase.from('member_fundraisers').select('*').eq('user_id', id).maybeSingle(),
    ]).then(([p, h, s, b, f]) => {
      if (cancelled) return
      const found = p.data as Profile | null
      setProfile(found)
      setBoard(
        ((b.data as BoardPosition[]) ?? []).find((x) => x.id === found?.board_position) ?? null,
      )
      setHours(h.data as MemberHours | null)
      setFundraisers(f.data as MemberFundraisers | null)
      setRecord((s.data as RecordRow[] | null) ?? [])
      setLoading(false)
    })

    return () => {
      cancelled = true
    }
  }, [id])

  if (loading) return <Spinner />
  if (!profile) return <EmptyState icon="🕳️" title="No such member" />

  const hourRows = record.filter((r) => r.source === 'hours')
  const fundRows = record.filter((r) => r.source === 'fundraiser')

  return (
    <div className="rise mx-auto max-w-3xl">
      <Link to="/directory" className="text-sm font-semibold muted hover:underline">
        ← Back to members
      </Link>

      <header className="mt-6 flex flex-wrap items-center gap-5">
        <Avatar name={profile.full_name} url={profile.avatar_url} size={88} />
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-[family-name:var(--font-display)] text-3xl font-semibold tracking-tight">
              {profile.full_name}
            </h1>
            <BoardBadge label={board?.label} />
            <RoleBadge role={profile.role} />
          </div>
          <p className="mt-1 text-sm muted">
            {[
              profile.title,
              gradeLabel(profile.grade),
              profile.graduation_year ? `Class of ${profile.graduation_year}` : null,
              profile.pronouns,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      </header>

      {profile.bio && <p className="mt-6 text-sm leading-relaxed">{profile.bio}</p>}

      <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat value={Number(hours?.approved_hours ?? 0).toFixed(1)} label="Hours served" />
        <Stat value={fundRows.length} label="Fundraisers" />
        <Stat value={gradeLabel(profile.grade) ?? '—'} label="Grade" />
        <Stat value={profile.graduation_year ?? '—'} label="Grad year" />
      </div>

      <div className="mt-3">
        <FundraiserStatus standing={fundraisers} />
      </div>

      <section className="card mt-8 p-6">
        <h2 className="label">Contact</h2>
        <dl className="mt-3 space-y-2 text-sm">
          <div className="flex gap-3">
            <dt className="w-20 muted">Email</dt>
            <dd>
              <a href={`mailto:${profile.email}`} className="hover:underline">
                {profile.email}
              </a>
            </dd>
          </div>
          {profile.phone && (
            <div className="flex gap-3">
              <dt className="w-20 muted">Phone</dt>
              <dd>
                <a href={`tel:${profile.phone}`} className="hover:underline">
                  {formatPhone(profile.phone)}
                </a>
              </dd>
            </div>
          )}
        </dl>
      </section>

      <RecordList
        title="Service hours"
        rows={hourRows}
        empty="No hours logged yet"
        aside={(r) => formatHours(r.hours)}
      />
      <RecordList title="Fundraisers" rows={fundRows} empty="No fundraisers yet" />
    </div>
  )
}

function RecordList({
  title,
  rows,
  empty,
  aside,
}: {
  title: string
  rows: RecordRow[]
  empty: string
  aside?: (row: RecordRow) => string
}) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 font-[family-name:var(--font-display)] text-xl font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm muted">{empty}</p>
      ) : (
        <ul className="card divide-y divide-[var(--line)] overflow-hidden">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center gap-4 px-5 py-3 text-sm">
              <span className="w-24 shrink-0 muted">{formatDate(r.on_date)}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {r.post_slug ? (
                    <Link to={`/post/${r.post_slug}`} className="hover:underline">
                      {r.what}
                    </Link>
                  ) : (
                    r.what
                  )}
                </p>
              </div>
              {r.kind === 'external' && <KindTag kind="external" />}
              {aside && <span className="shrink-0 font-semibold tabular-nums">{aside(r)}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
