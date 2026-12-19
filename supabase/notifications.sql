-- Store service_role_key, supabase_project_url, and water_reminder_cron_secret
-- in Supabase Vault. Set the same scheduler secret as WATER_REMINDER_CRON_SECRET
-- in Edge Function secrets before enabling the cron job.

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

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault with schema vault;

select cron.unschedule(jobid)
from cron.job
where jobname = 'cat-water-push-reminders';

select cron.schedule(
    'cat-water-push-reminders',
    '* * * * *',
    $job$
    select net.http_post(
        url := (
            select decrypted_secret
            from vault.decrypted_secrets
            where name = 'supabase_project_url'
            limit 1
        ) || '/functions/v1/send-water-reminders',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'Authorization', 'Bearer ' || (
                select decrypted_secret
                from vault.decrypted_secrets
                where name = 'water_reminder_cron_secret'
                limit 1
            ),
            'apikey', (
                select decrypted_secret
                from vault.decrypted_secrets
                where name = 'service_role_key'
                limit 1
            )
        ),
        body := jsonb_build_object('scheduled_at', now())
    );
    $job$
);
