-- One row per published skill. There are no versions: a published skill never changes, and an admin delete frees
-- its name for a new upload.
create table skills (
  id            text primary key,
  name          text not null unique,
  description   text not null,
  argument_hint text,
  apps          text[] not null,
  categories    text[] not null,
  tags          text[] not null default '{}',
  body          text not null,
  files         jsonb not null,
  archive       bytea not null,
  sha256        text not null,
  uploader      text,
  downloads     int not null default 0,
  created_at    timestamptz not null default now()
);

-- array_to_string is only STABLE, so an index can't call it directly. This wrapper is safe to mark IMMUTABLE: for
-- the same name, description and tags it always gives the same text. Queries must call it the same way to use the index.
create function skill_search_doc(name text, description text, tags text[]) returns tsvector
  language sql immutable parallel safe
  as $$ select to_tsvector('simple', name || ' ' || description || ' ' || array_to_string(tags, ' ')) $$;

create index skills_search on skills using gin (skill_search_doc(name, description, tags));
