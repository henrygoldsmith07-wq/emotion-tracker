-- Accounts and encrypted sync for Reflect.
--
-- Reflect was local-first with no server-side storage at all. This adds the
-- smallest backend that makes a Google account meaningful across devices,
-- WITHOUT weakening the privacy property the app is built on:
--
--   the server stores ciphertext it cannot read.
--
-- Reflection content is encrypted on the device with the user's existing vault
-- passphrase (AES-GCM, PBKDF2-SHA-256) before it is ever sent. The columns
-- below hold that opaque blob, its IV and salt. Nothing here can be decrypted
-- by this server, by the database, or by anyone reading a backup of it.

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  -- Google's stable subject claim. Preferred over email when matching, because
  -- it survives the user changing the address on their Google account.
  google_sub text unique,
  name text,
  image text,
  created_at timestamptz not null default now()
);

-- One row per user holding one sealed snapshot of their reflection stores.
--
-- Conflict handling is last-writer-wins on `updated_at`, decided by the client.
-- That is the honest choice here: the server cannot read the blob, so it has no
-- way to merge two versions, and pretending otherwise would silently corrupt a
-- reflection history. The UI shows both timestamps and asks.
create table if not exists user_state (
  user_id uuid primary key references users (id) on delete cascade,
  -- AES-GCM ciphertext plus the IV and salt needed to derive the key. Base64.
  payload jsonb not null,
  -- Bumped by the client on every push; used only for ordering, never trusted
  -- for authorization.
  updated_at timestamptz not null default now(),
  -- Schema version of the plaintext inside, so a newer client can migrate.
  version integer not null default 1
);

create index if not exists user_state_updated_idx on user_state (updated_at desc);
