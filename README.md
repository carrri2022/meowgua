# MeowGua

MeowGua is a browser-based cat water tracker. It lets you manage cat profiles, start and finish bowl sessions, calculate a household hydration target, review intake history, and receive an optional daily browser push reminder.

The app is a static HTML/CSS/JavaScript site backed by Supabase for authentication and synchronized tracker data.

## Features

- Email/password sign-up and sign-in with Supabase Auth
- Cat profiles with names and weights
- Daily household water targets based on combined cat weight
- Active bowl tracking with poured and leftover amounts
- Recent bowl history and delete controls
- Daily, weekly, and monthly intake charts
- Ounce/milliliter unit switching
- Cloud data synchronization through Supabase
- Optional daily Web Push reminders with a configurable local time
- Responsive layout and PWA-style push support through `sw.js`

## Data model

Tracker data is stored in a `user_trackers` row for each authenticated user:

- `user_id`: a reference to `auth.users(id)`
- `data`: a JSON object containing cats, bowls, the active bowl, selected unit, and notification settings

Push subscriptions are stored in `water_notification_subscriptions`:

- `endpoint`
- `user_id`
- `p256dh`
- `auth`
- `last_sent_local_date`

## Local development

This project has no package build step. Serve the repository with any static HTTP server:

```powershell
python -m http.server 8080
```

Then open `http://localhost:8080`.

`localhost` is treated as a secure context for browser APIs, but push notifications still require a browser that supports Web Push.

Chart.js and the Supabase JavaScript client are loaded from CDNs, so an internet connection is required for charts and account synchronization.

## Supabase setup

### 1. Create the tracker table

Run this SQL in the Supabase SQL editor:

```sql
create table if not exists public.user_trackers (
    user_id uuid primary key references auth.users(id) on delete cascade,
    data jsonb not null,
    updated_at timestamptz not null default now()
);

alter table public.user_trackers enable row level security;

drop policy if exists "Users manage their own tracker data"
    on public.user_trackers;

create policy "Users manage their own tracker data"
    on public.user_trackers
    for all
    to authenticated
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);

grant select, insert, update, delete
    on public.user_trackers
    to authenticated;

grant select, insert, update, delete
    on public.user_trackers
    to service_role;
```

### 2. Configure the app

Update these constants near the tracker initialization in `index.html`:

```javascript
const SUPABASE_URL = "https://your-project.supabase.co";
const SUPABASE_ANON_KEY = "your-publishable-or-anon-key";
const VAPID_PUBLIC_KEY = "your-vapid-public-key";
```

Use the project's public/publishable key in the browser. Never place the Supabase service-role key or VAPID private key in `index.html`.

### 3. Create notification infrastructure

Run [`supabase/notifications.sql`](supabase/notifications.sql) in the Supabase SQL editor. It creates the push subscription table and RLS policy.

Generate VAPID keys:

```powershell
npx web-push generate-vapid-keys
```

Set the following Edge Function secrets:

| Secret | Purpose |
|---|---|
| `SUPABASE_URL` | Your Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only access for reminder processing |
| `WATER_REMINDER_CRON_SECRET` | Shared bearer secret used by the scheduler |
| `VAPID_PUBLIC_KEY` | Public key used by the browser and push service |
| `VAPID_PRIVATE_KEY` | Server-only key used to sign push notifications |
| `VAPID_SUBJECT` | Contact URI, usually `mailto:you@example.com` |

Deploy the function with the Supabase CLI:

```powershell
supabase login
supabase link --project-ref your-project-ref
supabase secrets set `
  SUPABASE_URL="https://your-project.supabase.co" `
  SUPABASE_SERVICE_ROLE_KEY="your-service-role-key" `
  WATER_REMINDER_CRON_SECRET="a-long-random-secret" `
  VAPID_PUBLIC_KEY="your-vapid-public-key" `
  VAPID_PRIVATE_KEY="your-vapid-private-key" `
  VAPID_SUBJECT="mailto:you@example.com"

supabase functions deploy send-water-reminders --no-verify-jwt
```

The function configuration already sets `verify_jwt = false` in `supabase/config.toml`.

### 4. Schedule reminder delivery

The Edge Function accepts only `POST` requests with:

```text
Authorization: Bearer <WATER_REMINDER_CRON_SECRET>
```

Schedule it externally, for example every 15 minutes, with a service such as cron-job.org or a scheduled CI workflow. The GitHub Actions workflow in [`.github/workflows/send-water-reminders.yml`](.github/workflows/send-water-reminders.yml) can invoke the function manually.

Before using that workflow, configure:

- Repository variable `SUPABASE_URL`
- Repository variable `SUPABASE_PUBLISHABLE_KEY`
- Repository secret `WATER_REMINDER_CRON_SECRET`

The workflow sends a POST request to:

```text
https://your-project.supabase.co/functions/v1/send-water-reminders
```

For automatic scheduling, add a GitHub Actions `schedule` trigger or configure another scheduler to call the function at a short interval.

## Push notification requirements

Push reminders require:

- HTTPS in production
- A browser with Web Push and Service Worker support
- Notification permission from the signed-in user
- Matching VAPID public/private keys
- A running scheduler that invokes the Edge Function

On iPhone or iPad, open the site in Safari, choose **Share → Add to Home Screen**, and enable notifications after opening it from the Home Screen icon.

## Static hosting

Deploy `index.html`, `sw.js`, and `icon.png` to any HTTPS static host, such as GitHub Pages, Netlify, or Cloudflare Pages.

The site uses relative paths, so host it at the root or ensure all relative assets and `./sw.js` resolve correctly. If you change the VAPID public key, update the browser constant and keep it matched to the Edge Function private/public key pair.

## Project structure

```text
index.html                              # App UI, tracker logic, auth, and push setup
sw.js                                   # Web Push and notification click handling
icon.png                                # App icon
supabase/config.toml                    # Edge Function JWT configuration
supabase/notifications.sql              # Push subscription schema and RLS
supabase/functions/send-water-reminders/
  index.ts                              # Scheduled reminder Edge Function
.github/workflows/send-water-reminders.yml
                                        # Manual GitHub Actions reminder invocation
```

## Hydration calculation

The app estimates the household daily target as:

- `0.8 ounces × combined cat weight in pounds`, or
- `50 mL × combined cat weight in kilograms`

For each completed bowl, consumption is:

```text
consumed = max(0, poured amount - leftover amount)
```

The app marks intake as on track when it reaches at least 85% of the household target. These estimates are general guidance, not veterinary recommendations.
