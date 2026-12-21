-- Reminder scheduling is handled by .github/workflows/send-water-reminders.yml.
-- Re-running this SQL removes the previous Supabase cron job.

create table if not exists public.water_notification_subscriptions (
    endpoint text primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    p256dh text not null,
    auth text not null,
    last_sent_local_date date,
    created_at timestamptz not null default now()
);

create index if not exists water_notification_subscriptions_user_id_idx
    on public.water_notification_subscriptions(user_id);

alter table public.water_notification_subscriptions enable row level security;

drop policy if exists "Users manage their own water notification subscriptions"
    on public.water_notification_subscriptions;

create policy "Users manage their own water notification subscriptions"
    on public.water_notification_subscriptions
    for all
    to authenticated
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);

grant select, insert, update, delete
    on public.water_notification_subscriptions
    to authenticated;

grant select, insert, update, delete
    on public.water_notification_subscriptions
    to service_role;

grant select
    on public.user_trackers
    to service_role;

create extension if not exists pg_cron with schema pg_catalog;

select cron.unschedule(jobid)
from cron.job
where jobname = 'cat-water-push-reminders';
