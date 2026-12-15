-- =====================================================================
-- Key Club — update 015: internal / external hours, profile records,
-- per-date event times
--
--   1. hours_log.kind: 'internal' (a club event) or 'external' (service
--      done elsewhere). Entries whose description starts "External - "
--      become external, and the prefix is dropped.
--   2. member_record(user): a member's approved hours and fundraisers,
--      readable by any member, for profile pages. The rows themselves
--      stay private; this returns only what a profile shows.
--   3. posts.event_times: per-date start/end for a series whose dates
--      don't share one time. { "2026-12-20": ["09:00", "12:00"] }.
--      A date not in the map uses starts_at / ends_at as before.
--
-- Run after 014. Safe to re-run.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Internal / external
-- ---------------------------------------------------------------------
alter table public.hours_log
  add column if not exists kind text not null default 'internal';

alter table public.hours_log drop constraint if exists hours_log_kind;
alter table public.hours_log
  add constraint hours_log_kind check (kind in ('internal', 'external'));

update public.hours_log
   set kind = 'external',
       description = coalesce(
         nullif(trim(regexp_replace(description, '^\s*external\s*[-–—:]\s*', '', 'i')), ''),
         'External service'
       )
 where description ~* '^\s*external\s*[-–—:]';

create index if not exists hours_kind_idx on public.hours_log (kind);

-- ---------------------------------------------------------------------
-- 2. Profile record
-- ---------------------------------------------------------------------
create or replace function public.member_record(target uuid)
returns table (
  source     text,
  id         uuid,
  kind       text,
  on_date    date,
  hours      numeric,
  what       text,
  post_slug  text,
  post_title text
)
language sql
stable
security definer
set search_path = public
as $$
  select 'hours', h.id, h.kind, h.served_on, h.hours, h.description,
         p.slug, p.title
    from public.hours_log h
    left join public.posts p on p.id = h.post_id and p.published
   where h.user_id = target
     and h.status = 'approved'
     and public.is_member()
  union all
  select 'fundraiser', f.id, 'internal', f.participated_on, null, f.activity,
         p.slug, p.title
    from public.fundraiser_log f
    left join public.posts p on p.id = f.post_id and p.published
   where f.user_id = target
     and public.is_member()
   order by 4 desc, 1
$$;

revoke all on function public.member_record(uuid) from public, anon;
grant execute on function public.member_record(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 3. Per-date times
-- ---------------------------------------------------------------------
alter table public.posts
  add column if not exists event_times jsonb;

alter table public.posts drop constraint if exists posts_event_times_object;
alter table public.posts
  add constraint posts_event_times_object
  check (event_times is null or jsonb_typeof(event_times) = 'object');
