-- Progress sync schema for Network.io (Task 5)
-- Run this in the Supabase SQL editor to create the cloud progress tables.
--
-- Tables:
--   progress       — per-user completion rows (lesson/lab completions)
--   progress_meta  — per-user path reset watermarks
--
-- RLS: both tables enforce "own rows only" (auth.uid() = user_id).

-- ---------------------------------------------------------------------------
-- progress: one row per completion
--   path_id uses '' sentinel for unattributed items (labs, lessons without
--   pathId) — PK columns are NOT NULL, so null would fail on upsert.
-- ---------------------------------------------------------------------------
create table if not exists progress (
  user_id      uuid        not null,
  scope        text        not null,   -- 'lesson' | 'lab'
  path_id      text        not null default '',
  item_id      text        not null,
  completed_at timestamptz not null,
  primary key (user_id, scope, path_id, item_id)
);

-- ---------------------------------------------------------------------------
-- progress_meta: per-path reset watermark
-- ---------------------------------------------------------------------------
create table if not exists progress_meta (
  user_id  uuid        not null,
  path_id  text        not null,
  reset_at timestamptz not null,
  primary key (user_id, path_id)
);

-- ---------------------------------------------------------------------------
-- Row Level Security: own rows only
-- ---------------------------------------------------------------------------
alter table progress      enable row level security;
alter table progress_meta enable row level security;

create policy "own rows only" on progress
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "own rows only" on progress_meta
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
