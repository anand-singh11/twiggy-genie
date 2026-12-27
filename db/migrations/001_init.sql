-- Twiggy Genie schema. Money is stored as integer paise; ids are text; every
-- user-owned row carries user_id so isolation is enforced by queries AND constraints.

create table users (
  id               text primary key,
  email            text unique,                       -- normalised lower-case; null for evaluator users
  password_hash    text,                              -- scrypt; null for evaluator users
  display_name     text,
  is_eval          boolean not null default false,
  failed_logins    integer not null default 0,
  locked_until     timestamptz,
  created_at       timestamptz not null default now()
);

create table profiles (
  user_id          text primary key references users(id) on delete cascade,
  diet             text not null check (diet in ('veg','jain','eggetarian','nonveg')),
  allergens        text[] not null default '{}',
  city             text,
  address          text,
  lat              double precision,
  lng              double precision,
  default_budget   integer not null default 500 check (default_budget >= 0),   -- rupees
  updated_at       timestamptz not null default now()
);

-- Opaque bearer tokens. Only the SHA-256 is stored, so a database leak yields no usable tokens.
create table auth_tokens (
  token_hash       text primary key,
  user_id          text not null references users(id) on delete cascade,
  kind             text not null check (kind in ('session','eval','api')),
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null,
  last_used_at     timestamptz,
  revoked_at       timestamptz
);
create index auth_tokens_user_idx on auth_tokens (user_id);

create table restaurants (
  id               text primary key,
  name             text not null,
  city             text not null,
  area             text,
  cuisines         text[] not null default '{}',
  rating           double precision check (rating is null or (rating >= 0 and rating <= 5)),
  price_band       integer check (price_band between 1 and 4), -- dataset supplies 1..4 (v1 uses 1..3)
  description      text,
  lat              double precision,
  lng              double precision,
  distance_km      double precision,                  -- fixed distance if the dataset supplies one
  is_open          boolean,                           -- authoritative flag when provided (null = unknown)
  opens_at         text,                              -- 'HH:MM' (IST), parsed from open_hours (supports overnight e.g. 18:00-02:00)
  closes_at        text,
  avg_prep_minutes integer,
  source           text not null default 'import',
  raw              jsonb not null default '{}'::jsonb,
  updated_at       timestamptz not null default now()
);
create index restaurants_city_idx on restaurants (lower(city));
create index restaurants_city_open_idx on restaurants (lower(city), is_open);

create table dishes (
  id               text primary key,
  restaurant_id    text not null references restaurants(id) on delete cascade,
  name             text not null,
  description      text,
  category         text,
  price_paise      integer not null check (price_paise >= 0), -- dataset price (rupees) stored as integer paise
  veg_type         text check (veg_type in ('veg','egg','nonveg')), -- matches dataset veg_type; null = unknown
  is_veg           boolean,                           -- null = unknown -> fail closed for veg-type diets
  is_egg           boolean,                           -- contains egg
  is_jain          boolean,                           -- verified Jain-friendly
  spice_level      integer check (spice_level between 0 and 10), -- v1 dataset uses 0..5
  allergens        text[],                            -- NULL = unverified, '{}' = verified none
  prep_minutes     integer not null default 15 check (prep_minutes >= 0),
  rating           double precision check (rating is null or (rating >= 0 and rating <= 5)),
  is_available     boolean not null default true,
  raw              jsonb not null default '{}'::jsonb,
  updated_at       timestamptz not null default now()
);
create index dishes_restaurant_idx on dishes (restaurant_id);
create index dishes_restaurant_avail_idx on dishes (restaurant_id, is_available);

create table carts (
  id               text primary key,
  user_id          text not null references users(id) on delete cascade,
  restaurant_id    text references restaurants(id),
  status           text not null default 'active' check (status in ('active','converted','abandoned')),
  version          integer not null default 0,        -- bumped on every change; invalidates confirmations
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create unique index carts_one_active_per_user on carts (user_id) where status = 'active';

create table cart_items (
  cart_id          text not null references carts(id) on delete cascade,
  dish_id          text not null references dishes(id),
  quantity         integer not null check (quantity > 0 and quantity <= 100),
  added_at         timestamptz not null default now(),
  primary key (cart_id, dish_id)
);

-- A confirmation is a server-side, single-use authorisation to place ONE exact cart.
create table confirmations (
  id_hash              text primary key,              -- sha256(confirmation id); the id itself is never stored
  user_id              text not null references users(id) on delete cascade,
  cart_id              text not null references carts(id),
  cart_version         integer not null,
  cart_hash            text not null,                 -- hash of restaurant + items + prices + totals
  restaurant_id        text not null,
  total_paise          integer not null,
  snapshot             jsonb not null,
  over_limit_reasons   text[] not null default '{}',
  over_limit_approved  boolean not null default false,
  created_at           timestamptz not null default now(),
  expires_at           timestamptz not null,
  superseded_at        timestamptz,
  consumed_at          timestamptz,
  order_id             text
);
create index confirmations_user_idx on confirmations (user_id, created_at desc);

create table orders (
  id                  text primary key,
  user_id             text not null references users(id),
  restaurant_id       text not null references restaurants(id),
  status              text not null check (status in ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  subtotal_paise      integer not null,
  delivery_fee_paise  integer not null,
  tax_paise           integer not null,
  total_paise         integer not null,
  eta_minutes         integer not null,
  delivery_address    text,
  delivery_lat        double precision,
  delivery_lng        double precision,
  confirmation_hash   text not null unique,           -- database-level guarantee: one order per confirmation
  placed_at           timestamptz not null,
  sim_total_seconds   integer not null,               -- lifecycle length chosen at placement
  sim_prep_fraction   double precision not null default 0.5,
  cancelled_at        timestamptz,
  cancel_reason       text,
  delivered_at        timestamptz,
  created_at          timestamptz not null default now()
);
create index orders_user_idx on orders (user_id, placed_at desc);

create table order_items (
  order_id         text not null references orders(id) on delete cascade,
  dish_id          text not null,
  name             text not null,
  quantity         integer not null,
  unit_price_paise integer not null,                  -- price snapshot: later menu changes never alter an order
  primary key (order_id, dish_id)
);

create table order_events (
  order_id         text not null references orders(id) on delete cascade,
  status           text not null,
  occurred_at      timestamptz not null,
  note             text,
  primary key (order_id, status)                      -- idempotent lifecycle: a transition is recorded once
);

create table audit_logs (
  id               serial primary key,
  user_id          text,
  action           text not null,
  outcome          text not null check (outcome in ('ok','rejected','error')),
  code             text,
  meta             jsonb not null default '{}'::jsonb,
  request_id       text,
  created_at       timestamptz not null default now()
);
create index audit_logs_user_idx on audit_logs (user_id, created_at desc);

create table chat_sessions (
  id               text primary key,
  user_id          text not null references users(id) on delete cascade,
  state            jsonb not null default '{}'::jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create table dataset_meta (
  key              text primary key,
  value            jsonb not null,
  updated_at       timestamptz not null default now()
);
