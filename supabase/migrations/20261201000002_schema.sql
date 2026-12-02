-- A4 tables, constraints and indexes.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  role text not null default 'user' check (role in ('user', 'admin')),
  created_at timestamptz not null default now()
);

create table public.sop_documents (
  id uuid primary key default gen_random_uuid(),
  doc_key text not null,
  number int,
  title text not null,
  owner text,
  applies_to text,
  last_reviewed date,
  metadata jsonb not null default '{}'::jsonb,
  source_filename text,
  version int not null,
  content_hash text not null,
  raw_markdown text not null,
  status text not null check (status in ('active', 'superseded', 'deleted')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  superseded_at timestamptz,
  unique (doc_key, version)
);
create unique index sop_documents_one_active on public.sop_documents (doc_key) where status = 'active';

create table public.sop_sections (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.sop_documents (id) on delete restrict,
  section_key text not null,
  part int not null default 1,
  parent_key text,
  depth int not null,
  ordinal int not null,
  numbering text,
  heading text,
  heading_path text[] not null default '{}',
  content_md text not null,
  content_hash text not null,
  embed_hash text not null,
  embed_text text not null,
  template_ids text[] not null default '{}',
  xrefs jsonb not null default '[]'::jsonb,
  token_count int not null default 0,
  tsv tsvector generated always as (to_tsvector('english', embed_text)) stored,
  embedding extensions.vector(1536),
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  unique (document_id, section_key, part)
);
create index sop_sections_embedding_hnsw on public.sop_sections
  using hnsw (embedding extensions.vector_cosine_ops) where is_active;
create index sop_sections_tsv_gin on public.sop_sections using gin (tsv);
create index sop_sections_key_active on public.sop_sections (section_key) where is_active;

create table public.chat_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null default 'New conversation',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index chat_sessions_user on public.chat_sessions (user_id, updated_at desc);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.chat_sessions (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  status text check (status in ('answered', 'partial', 'not_covered', 'error')),
  answer jsonb,
  created_at timestamptz not null default now(),
  check ((role = 'user' and status is null) or (role = 'assistant' and status is not null))
);
create index messages_session on public.messages (session_id, created_at);

create table public.citations (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.messages (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  section_id uuid not null references public.sop_sections (id) on delete restrict,
  section_key text not null,
  kind text not null check (kind in ('claim', 'relationship', 'not_covered')),
  quote_fragments text[] not null,
  verification jsonb not null default '{}'::jsonb,
  ordinal int not null
);
create index citations_message on public.citations (message_id);
create index citations_section_user on public.citations (section_id, user_id);

create table public.llm_calls (
  id uuid primary key default gen_random_uuid(),
  message_id uuid references public.messages (id) on delete cascade,
  user_id uuid references auth.users (id) on delete cascade,
  purpose text not null check (purpose in ('rewrite', 'answer', 'entailment', 'embedding')),
  tier int,
  model text not null,
  prompt_tokens int,
  completion_tokens int,
  latency_ms int,
  retrieval jsonb,
  created_at timestamptz not null default now()
);
create index llm_calls_created on public.llm_calls (created_at desc);

create table public.rate_limits (
  key text not null,
  window_start timestamptz not null,
  count int not null default 0,
  primary key (key, window_start)
);

create table public.ingestion_runs (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid references auth.users (id) on delete set null,
  source text not null check (source in ('folder', 'upload', 'editor', 'delete')),
  status text not null check (status in ('applied', 'rejected', 'no_changes')),
  summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
