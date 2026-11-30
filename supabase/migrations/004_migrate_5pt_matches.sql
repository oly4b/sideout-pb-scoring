-- Ensure target_score check constraints allow 5 on both sessions and matches
alter table public.sessions
  drop constraint if exists sessions_target_score_check;

alter table public.sessions
  add constraint sessions_target_score_check
  check (target_score in (5, 7, 11, 15, 21));

alter table public.matches
  drop constraint if exists matches_target_score_check;

alter table public.matches
  add constraint matches_target_score_check
  check (target_score in (5, 7, 11, 15, 21));

-- Reclassify completed matches played to 5 points under the 5-point (first to 5) format
update public.matches
set
  target_score = 5,
  win_by_two = false,
  live_state = case
    when live_state is not null then
      jsonb_set(
        jsonb_set(live_state, '{targetScore}', '5'::jsonb),
        '{winByTwo}',
        'false'::jsonb
      )
    else null
  end
where
  status = 'completed'
  and greatest(team_a_score, team_b_score) = 5
  and (target_score <> 5 or win_by_two <> false);

-- Reclassify sessions whose completed matches were all 5-point games
update public.sessions s
set
  target_score = 5,
  win_by_two = false
where
  exists (
    select 1 from public.matches m
    where m.session_id = s.id and m.status = 'completed'
  )
  and not exists (
    select 1 from public.matches m
    where m.session_id = s.id and (m.status <> 'completed' or m.target_score <> 5)
  )
  and (s.target_score <> 5 or s.win_by_two <> false);
