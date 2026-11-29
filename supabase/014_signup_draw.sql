-- =====================================================================
-- Key Club — update 014: random draws for popular events
--
-- An event can now fill its spots by DRAW instead of first come, first
-- served. Sign-ups open to twice as many people as there are spots (the
-- "pool"), then an officer clicks Draw and the database picks at random.
--
--   entered   in the pool, waiting for the draw
--   going     selected (or given a spot after the selection)
--   waitlist  not picked; draw_rank orders the alternates
--
-- Why the database does the picking, not the browser:
--   * The randomness can't be steered. An officer can't re-roll in their
--     browser until their friends come up.
--   * One live draw per date. Undoing one is allowed (mistakes happen) but
--     it's recorded with who and why, and members can see it happened.
--   * It's verifiable. The draw stores a random seed and the entrant
--     order; the order is sha256(seed || ':' || user_id), ascending. Any
--     member's browser recomputes it and checks the officers didn't edit it.
--
-- When a picked member drops out (cancels, "I can't go" link, or an
-- officer removes them) the next alternate is promoted automatically and
-- emailed. Emails go through draw_emails, sent by the Apps Script
-- (google-apps-script/EventDraws.gs) on the same once-a-minute trigger as
-- event reminders.
--
-- Run after 013. Safe to re-run.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Posts: how sign-ups are filled, and how big the pool is.
--    draw_pool NULL means "twice the spots".
-- ---------------------------------------------------------------------
alter table public.posts
  add column if not exists signup_mode text not null default 'first_come';
alter table public.posts
  add column if not exists draw_pool integer;

alter table public.posts drop constraint if exists posts_signup_mode_check;
alter table public.posts
  add constraint posts_signup_mode_check
  check (signup_mode in ('first_come', 'draw'));

-- A draw needs a number of spots to draw for, and only events take sign-ups.
alter table public.posts drop constraint if exists posts_draw_needs_capacity;
alter table public.posts
  add constraint posts_draw_needs_capacity
  check (signup_mode = 'first_come' or (category = 'event' and capacity is not null));

alter table public.posts drop constraint if exists posts_draw_pool_check;
alter table public.posts
  add constraint posts_draw_pool_check
  check (draw_pool is null or (draw_pool > 0 and (capacity is null or draw_pool >= capacity)));

create or replace function public.draw_pool_size(p public.posts)
returns integer language sql immutable as $fn$
  select coalesce(p.draw_pool, p.capacity * 2);
$fn$;

-- ---------------------------------------------------------------------
-- 2. Sign-ups: the new status, and the draw order.
-- ---------------------------------------------------------------------
alter table public.event_signups drop constraint if exists event_signups_status_check;
alter table public.event_signups
  add constraint event_signups_status_check
  check (status in ('going', 'waitlist', 'entered'));

alter table public.event_signups add column if not exists draw_rank integer;
alter table public.event_signups add column if not exists promoted_at timestamptz;

-- ---------------------------------------------------------------------
-- 3. The draw record. Readable by every member, written only by the
--    functions below.
-- ---------------------------------------------------------------------
create table if not exists public.event_draws (
  id          uuid primary key default gen_random_uuid(),
  post_id     uuid not null references public.posts(id) on delete cascade,
  occurs_on   date,
  capacity    integer not null,
  -- Always 0 now: every sign-up before the selection is an entrant.
  -- Kept so existing rows and the app's types stay valid.
  guaranteed  integer not null default 0,
  -- Spots the selection filled: capacity, or fewer if fewer entered.
  picked      integer not null,
  -- Every entrant, in drawn order. The first `picked` got in.
  entrants    uuid[] not null default '{}',
  seed        text not null,
  notify      boolean not null default true,
  drawn_by    uuid references public.profiles(id) on delete set null,
  drawn_at    timestamptz not null default now(),
  voided_at   timestamptz,
  voided_by   uuid references public.profiles(id) on delete set null,
  void_reason text check (char_length(void_reason) <= 500)
);

create unique index if not exists event_draws_one_live
  on public.event_draws (post_id, coalesce(occurs_on, '0001-01-01'::date))
  where voided_at is null;

alter table public.event_draws enable row level security;

drop policy if exists event_draws_read on public.event_draws;
create policy event_draws_read on public.event_draws
  for select to authenticated using (public.is_member());

grant select on public.event_draws to authenticated;

-- ---------------------------------------------------------------------
-- 4. The email queue: one row per person per result.
-- ---------------------------------------------------------------------
create table if not exists public.draw_emails (
  id           uuid primary key default gen_random_uuid(),
  draw_id      uuid references public.event_draws(id) on delete cascade,
  post_id      uuid not null references public.posts(id) on delete cascade,
  occurs_on    date,
  user_id      uuid not null references public.profiles(id) on delete cascade,
  kind         text not null check (kind in ('picked', 'alternate', 'promoted')),
  alternate_no integer,
  status       text not null default 'queued'
                 check (status in ('queued', 'sending', 'sent', 'failed', 'cancelled')),
  created_at   timestamptz not null default now(),
  claimed_at   timestamptz,
  sent_at      timestamptz,
  detail       text
);

create index if not exists draw_emails_queued_idx
  on public.draw_emails (created_at) where status = 'queued';
create index if not exists draw_emails_post_idx
  on public.draw_emails (post_id, occurs_on);

alter table public.draw_emails enable row level security;

drop policy if exists draw_emails_admin_read on public.draw_emails;
create policy draw_emails_admin_read on public.draw_emails
  for select to authenticated using (public.is_admin());

grant select on public.draw_emails to authenticated;

-- ---------------------------------------------------------------------
-- 5. Helpers.
-- ---------------------------------------------------------------------

-- The live draw for one date, if there is one.
create or replace function public.live_draw(p_post_id uuid, p_occurs_on date)
returns public.event_draws language sql stable security definer set search_path = public as $fn$
  select * from public.event_draws d
   where d.post_id = p_post_id
     and d.occurs_on is not distinct from p_occurs_on
     and d.voided_at is null
   limit 1;
$fn$;

-- Promote alternates, best rank first, until the date is full again.
-- Returns how many were promoted. No promotions for a date already past:
-- removing a no-show afterwards shouldn't email someone "you're in".
create or replace function public.fill_spots_internal(p_post_id uuid, p_occurs_on date)
returns integer language plpgsql security definer set search_path = public as $fn$
declare
  v_post  public.posts;
  v_draw  public.event_draws;
  v_day   date;
  v_going integer;
  v_next  public.event_signups;
  v_count integer := 0;
begin
  select * into v_post from public.posts where id = p_post_id;
  if not found or v_post.signup_mode <> 'draw' or v_post.capacity is null then return 0; end if;

  v_draw := public.live_draw(p_post_id, p_occurs_on);
  if v_draw.id is null then return 0; end if;

  v_day := coalesce(p_occurs_on, (v_post.starts_at at time zone 'Asia/Seoul')::date);
  if v_day is not null and v_day < (now() at time zone 'Asia/Seoul')::date then return 0; end if;

  loop
    select count(*) into v_going
      from public.event_signups
     where post_id = p_post_id and occurs_on is not distinct from p_occurs_on and status = 'going';
    exit when v_going >= v_post.capacity;

    select * into v_next
      from public.event_signups
     where post_id = p_post_id and occurs_on is not distinct from p_occurs_on
       and status = 'waitlist' and draw_rank is not null
     order by draw_rank
     limit 1
     for update skip locked;
    exit when not found;

    update public.event_signups set status = 'going', promoted_at = now() where id = v_next.id;
    v_count := v_count + 1;

    if v_draw.notify then
      insert into public.draw_emails (draw_id, post_id, occurs_on, user_id, kind)
      values (v_draw.id, p_post_id, p_occurs_on, v_next.user_id, 'promoted');
    end if;
  end loop;

  return v_count;
end;
$fn$;

revoke all on function public.fill_spots_internal(uuid, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. Run a draw. Officers only.
-- ---------------------------------------------------------------------
create or replace function public.run_draw(
  p_post_id uuid,
  p_occurs_on date default null,
  p_notify boolean default true
)
returns public.event_draws language plpgsql security definer set search_path = public as $fn$
declare
  v_post       public.posts;
  v_series     boolean;
  v_key        date;
  v_guaranteed integer;
  v_spots      integer;
  v_seed       text;
  v_order      uuid[];
  v_picked     integer;
  v_draw       public.event_draws;
begin
  if not public.is_admin() then
    raise exception 'Only officers can run the selection.' using errcode = '42501';
  end if;

  -- Locks the event, so sign-ups and a second click wait for this to finish.
  select * into v_post from public.posts where id = p_post_id for update;
  if not found then raise exception 'That event no longer exists.'; end if;
  if v_post.signup_mode <> 'draw' then
    raise exception 'This event uses first come, first served sign-ups, not random selection.';
  end if;

  v_series := coalesce(array_length(v_post.event_dates, 1), 0) > 1;
  v_key := case when v_series then p_occurs_on else null end;
  if v_series and v_key is null then raise exception 'Choose the date to run the selection for.'; end if;

  if (public.live_draw(p_post_id, v_key)).id is not null then
    raise exception 'The selection for this % has already been run.', case when v_series then 'date' else 'event' end;
  end if;

  -- No reserved spots: everyone signed up for this date is an entrant,
  -- including anyone who signed up while the event was first come.
  v_guaranteed := 0;
  v_spots := v_post.capacity;

  -- 128 random bits from the server's CSPRNG.
  v_seed := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

  -- Only active members are drawn. The order is a pure function of the
  -- seed and the user ids, so anyone can recompute it.
  select coalesce(array_agg(x.user_id order by x.h), '{}') into v_order
    from (
      select s.user_id, sha256(convert_to(v_seed || ':' || s.user_id::text, 'UTF8')) as h
        from public.event_signups s
        join public.profiles p on p.id = s.user_id
        join public.members  m on m.email = p.email and m.active
       where s.post_id = p_post_id and s.occurs_on is not distinct from v_key
         and s.status in ('entered', 'going')
    ) x;

  v_picked := least(v_spots, coalesce(array_length(v_order, 1), 0));

  update public.event_signups s
     set status = case when t.ord <= v_spots then 'going' else 'waitlist' end,
         draw_rank = t.ord
    from unnest(v_order) with ordinality as t(uid, ord)
   where s.post_id = p_post_id and s.occurs_on is not distinct from v_key and s.user_id = t.uid;

  -- Entries from members deactivated since signing up: out of the draw.
  update public.event_signups
     set status = 'waitlist', draw_rank = null
   where post_id = p_post_id and occurs_on is not distinct from v_key
     and status in ('entered', 'going') and draw_rank is null;

  insert into public.event_draws
    (post_id, occurs_on, capacity, guaranteed, picked, entrants, seed, notify, drawn_by)
  values
    (p_post_id, v_key, v_post.capacity, v_guaranteed, v_picked, v_order, v_seed, p_notify, auth.uid())
  returning * into v_draw;

  if p_notify then
    insert into public.draw_emails (draw_id, post_id, occurs_on, user_id, kind, alternate_no)
    select v_draw.id, p_post_id, v_key, t.uid,
           case when t.ord <= v_spots then 'picked' else 'alternate' end,
           case when t.ord > v_spots then (t.ord - v_spots)::int end
      from unnest(v_order) with ordinality as t(uid, ord);
  end if;

  return v_draw;
end;
$fn$;

grant execute on function public.run_draw(uuid, date, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- 7. Undo a draw. Everyone drawn goes back into the pool; emails not
--    yet sent are cancelled. The record stays, marked void, with who
--    undid it and why, so a re-draw is never invisible.
-- ---------------------------------------------------------------------
create or replace function public.undo_draw(p_draw_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $fn$
declare
  v_draw public.event_draws;
begin
  if not public.is_admin() then
    raise exception 'Only officers can reverse a selection.' using errcode = '42501';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A reason is required to reverse a selection. Members can see it.';
  end if;

  select * into v_draw from public.event_draws where id = p_draw_id and voided_at is null for update;
  if not found then raise exception 'That selection has already been reversed.'; end if;

  perform 1 from public.posts where id = v_draw.post_id for update;

  -- Void first, so the promotion trigger sees no live draw while resetting.
  -- Everyone goes back into the pool.
  update public.event_draws
     set voided_at = now(), voided_by = auth.uid(), void_reason = left(trim(p_reason), 500)
   where id = p_draw_id;

  update public.event_signups
     set status = 'entered', draw_rank = null, promoted_at = null
   where post_id = v_draw.post_id and occurs_on is not distinct from v_draw.occurs_on;

  update public.draw_emails
     set status = 'cancelled', detail = 'Selection reversed before this was sent.'
   where post_id = v_draw.post_id and occurs_on is not distinct from v_draw.occurs_on
     and status = 'queued';
end;
$fn$;

grant execute on function public.undo_draw(uuid, text) to authenticated;

-- Officers: promote alternates into open spots (after raising capacity).
create or replace function public.fill_spots(p_post_id uuid, p_occurs_on date default null)
returns integer language plpgsql security definer set search_path = public as $fn$
begin
  if not public.is_admin() then
    raise exception 'Only officers can do that.' using errcode = '42501';
  end if;
  perform 1 from public.posts where id = p_post_id for update;
  return public.fill_spots_internal(p_post_id, p_occurs_on);
end;
$fn$;

grant execute on function public.fill_spots(uuid, date) to authenticated;

-- ---------------------------------------------------------------------
-- 8. Sign-ups decide their own status for a draw event. Whatever the
--    browser sends, the database sets it:
--      before the draw           -> entered, unless the pool is full
--                                   (an officer adding someone skips the limit)
--      after the draw, room left -> going
--      after the draw, full      -> waitlist, at the back of the line
-- ---------------------------------------------------------------------
create or replace function public.signup_draw_status()
returns trigger language plpgsql security definer set search_path = public as $fn$
declare
  v_post    public.posts;
  v_live    boolean;
  v_going   integer;
  v_entered integer;
begin
  select * into v_post from public.posts where id = new.post_id for update;
  if not found or v_post.signup_mode <> 'draw' then return new; end if;

  new.draw_rank := null;
  new.promoted_at := null;

  v_live := (public.live_draw(new.post_id, new.occurs_on)).id is not null;

  -- An officer adding someone: into the pool before the selection, straight
  -- into a spot after it.
  if new.added_by is not null then
    new.status := case when v_live then 'going' else 'entered' end;
    return new;
  end if;

  select count(*) filter (where status = 'going'),
         count(*) filter (where status = 'entered')
    into v_going, v_entered
    from public.event_signups
   where post_id = new.post_id and occurs_on is not distinct from new.occurs_on;

  if v_live then
    if v_going < v_post.capacity then
      new.status := 'going';
    else
      new.status := 'waitlist';
      select coalesce(max(draw_rank), 0) + 1 into new.draw_rank
        from public.event_signups
       where post_id = new.post_id and occurs_on is not distinct from new.occurs_on;
    end if;
  else
    if v_going + v_entered >= public.draw_pool_size(v_post) then
      raise exception 'Entries for this event are closed. The limit of % has been reached.', public.draw_pool_size(v_post)
        using errcode = 'P0001';
    end if;
    new.status := 'entered';
  end if;
  return new;
end;
$fn$;

drop trigger if exists signups_draw_status on public.event_signups;
create trigger signups_draw_status
  before insert on public.event_signups
  for each row execute function public.signup_draw_status();

-- A picked member leaving frees a spot: the next alternate gets it.
create or replace function public.signup_promote_next()
returns trigger language plpgsql security definer set search_path = public as $fn$
begin
  if old.status <> 'going' then return null; end if;
  if tg_op = 'UPDATE' and new.status = 'going' then return null; end if;
  perform public.fill_spots_internal(old.post_id, old.occurs_on);
  return null;
end;
$fn$;

drop trigger if exists signups_promote_next on public.event_signups;
create trigger signups_promote_next
  after delete or update of status on public.event_signups
  for each row execute function public.signup_promote_next();

-- ---------------------------------------------------------------------
-- 9. Switching an event's mode keeps its sign-ups meaningful.
--      draw -> first come: everyone still in the pool is going.
--      first come -> draw: existing sign-ups become entrants.
--    Capacity raised after a draw: alternates move up.
-- ---------------------------------------------------------------------
create or replace function public.posts_signup_mode_changed()
returns trigger language plpgsql security definer set search_path = public as $fn$
declare
  r record;
begin
  if old.signup_mode = 'draw' and new.signup_mode = 'first_come' then
    update public.event_signups set status = 'going' where post_id = new.id and status = 'entered';
  end if;
  if old.signup_mode = 'first_come' and new.signup_mode = 'draw' then
    update public.event_signups s set status = 'entered', draw_rank = null
     where s.post_id = new.id and s.status = 'going'
       and (public.live_draw(new.id, s.occurs_on)).id is null;
  end if;
  if new.signup_mode = 'draw' and coalesce(new.capacity, 0) > coalesce(old.capacity, 0) then
    for r in select distinct occurs_on from public.event_draws where post_id = new.id and voided_at is null loop
      perform public.fill_spots_internal(new.id, r.occurs_on);
    end loop;
  end if;
  return null;
end;
$fn$;

drop trigger if exists posts_signup_mode on public.posts;
create trigger posts_signup_mode
  after update of signup_mode, capacity on public.posts
  for each row execute function public.posts_signup_mode_changed();

-- ---------------------------------------------------------------------
-- 10. Repair: events switched to random selection under the first
--     version of this file kept their existing sign-ups as reserved
--     spots. Any date not yet selected gets them back as entrants.
-- ---------------------------------------------------------------------
update public.event_signups s
   set status = 'entered', draw_rank = null
  from public.posts p
 where p.id = s.post_id
   and p.signup_mode = 'draw'
   and s.status = 'going'
   and (public.live_draw(s.post_id, s.occurs_on)).id is null;
