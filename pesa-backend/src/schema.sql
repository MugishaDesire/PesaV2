-- Pesa: users, one-time codes, sessions. Safe to run more than once.
create table if not exists users (
  id text primary key,
  name text not null,
  email text not null unique,
  password_hash text not null,
  email_verified boolean not null default false,
  created_at timestamptz not null
);
-- Wrong-password counter and the lock (added later, so an existing database gets the columns too)
alter table users add column if not exists failed_logins integer not null default 0;
alter table users add column if not exists locked_until timestamptz;

create table if not exists otp_codes (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  purpose text not null,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  consumed_at timestamptz,
  created_at timestamptz not null
);
create index if not exists otp_codes_user_purpose on otp_codes (user_id, purpose, created_at);

create table if not exists sessions (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null
);
create index if not exists sessions_user on sessions (user_id);

-- One plan per user per month: how much they have, how much they save, and whether the savings are paid
create table if not exists monthly_plans (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  month text not null,
  available_amount integer not null,
  savings_amount integer not null,
  savings_status text not null default 'unpaid',
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (user_id, month)
);

-- The spending limit a user gives to each category, for one month
create table if not exists budgets (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  month text not null,
  category_id text not null,
  limit_amount integer not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (user_id, month, category_id)
);

-- Money a user spends. It only counts once its payment is confirmed (BR5).
create table if not exists expenses (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  month text not null,
  category_id text not null,
  custom_name text,
  amount integer not null,
  spent_on text not null, -- kept as "YYYY-MM-DD" text so no timezone can shift the day
  status text not null default 'pending_payment',
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create index if not exists expenses_user_month on expenses (user_id, month);

-- One row per confirmed payment (savings or expense). The MoMo transaction id is unique, so one SMS can pay only once.
create table if not exists payments (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  purpose text not null,
  target_id text not null,
  amount integer not null,
  recipient_phone text not null,
  txn_id text unique,
  proof text,
  created_at timestamptz not null
);
