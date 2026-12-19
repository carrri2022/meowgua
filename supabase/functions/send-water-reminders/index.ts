import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

type Bowl = {
    pouredMl: number;
    leftoverMl: number;
    startMs: number;
    endMs: number;
};

type Cat = {
    name: string;
    weightLb: number;
};

function getLocalParts(date: Date, timeZone: string) {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
    }).formatToParts(date);
    const values: Record<string, string> = {};
    for (const part of parts) {
        if (part.type !== "literal") values[part.type] = part.value;
    }
    return {
        date: `${values.year}-${values.month}-${values.day}`,
        time: `${values.hour}:${values.minute}`
    };
}

function dailyAverageMl(bowls: Bowl[], today: string, timeZone: string, nowMs: number) {
    let total = 0;
    for (const bowl of bowls) {
        if (
            !Number.isFinite(bowl.pouredMl) ||
            !Number.isFinite(bowl.leftoverMl) ||
            !Number.isFinite(bowl.startMs) ||
            !Number.isFinite(bowl.endMs) ||
            bowl.endMs < bowl.startMs ||
            bowl.endMs > nowMs
        ) continue;

        const startDate = getLocalParts(new Date(bowl.startMs), timeZone).date;
        const endDate = getLocalParts(new Date(bowl.endMs), timeZone).date;
        if (startDate > today || endDate < today) continue;

        const days = Math.max((bowl.endMs - bowl.startMs) / 86400000, 0.5);
        total += Math.max(0, bowl.pouredMl - bowl.leftoverMl) / days;
    }
    return total;
}

Deno.serve(async (request) => {
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    const projectUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const schedulerSecret = Deno.env.get("WATER_REMINDER_CRON_SECRET");
    const vapidPublicKey = Deno.env.get("VAPID_PUBLIC_KEY");
    const vapidPrivateKey = Deno.env.get("VAPID_PRIVATE_KEY");
    const vapidSubject = Deno.env.get("VAPID_SUBJECT");
    if (!projectUrl || !serviceRoleKey || !schedulerSecret || !vapidPublicKey || !vapidPrivateKey || !vapidSubject) {
        console.error("Reminder function is missing one or more required secrets.");
        return Response.json({ error: "Required Supabase or VAPID secrets are missing." }, { status: 500 });
    }
    if (request.headers.get("authorization") !== `Bearer ${schedulerSecret}`) {
        console.error("Reminder function rejected the scheduler secret.");
        return new Response("Unauthorized", { status: 401 });
    }

    webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
    const supabase = createClient(projectUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false }
    });
    const now = new Date();
    const { data: subscriptions, error: subscriptionError } = await supabase
        .from("water_notification_subscriptions")
        .select("endpoint,user_id,p256dh,auth,last_sent_local_date");
    if (subscriptionError) {
        console.error("Could not load push subscriptions:", subscriptionError.message);
        return Response.json({ error: subscriptionError.message }, { status: 500 });
    }

    let sent = 0;
    let skipped = 0;
    let failed = 0;
    for (const subscription of subscriptions || []) {
        try {
            const { data: tracker, error: trackerError } = await supabase
                .from("user_trackers")
                .select("data")
                .eq("user_id", subscription.user_id)
                .maybeSingle();
            if (trackerError) throw trackerError;

            const data = tracker?.data;
            const notifications = data?.notifications;
            if (!notifications || typeof notifications.time !== "string") {
                skipped++;
                continue;
            }
            const timeZone = typeof notifications.timeZone === "string" ? notifications.timeZone : "UTC";
            let localNow: ReturnType<typeof getLocalParts>;
            try {
                localNow = getLocalParts(now, timeZone);
            } catch {
                throw new Error(`Invalid notification time zone: ${timeZone}`);
            }
            if (localNow.time < notifications.time || subscription.last_sent_local_date === localNow.date) {
                skipped++;
                continue;
            }
            console.log("Water reminder is due for a subscription.");

            const cats = Array.isArray(data.cats) ? data.cats as Cat[] : [];
            const bowls = Array.isArray(data.bowls) ? data.bowls as Bowl[] : [];
            const totalWeightLb = cats.reduce((total, cat) => {
                return total + (Number.isFinite(cat.weightLb) && cat.weightLb > 0 ? cat.weightLb : 0);
            }, 0);
            const unit = data.unit === "mL" ? "mL" : "oz";
            const targetMl = unit === "oz"
                ? totalWeightLb * 0.8 * 29.5735295625
                : totalWeightLb / 2.2046226218 * 50;
            const averageMl = dailyAverageMl(bowls, localNow.date, timeZone, now.getTime());
            const average = unit === "oz" ? averageMl / 29.5735295625 : averageMl;
            const target = unit === "oz" ? targetMl / 29.5735295625 : targetMl;
            const onTrack = targetMl > 0 && averageMl >= targetMl * 0.85;
            const names = cats
                .map((cat) => cat.name)
                .filter((name) => typeof name === "string" && name.trim())
                .slice(0, 2);
            const subject = names.length === 1 ? `${names[0]} is` : `${names.length ? names.join(" & ") : "Your cats"} are`;
            const body = targetMl <= 0
                ? "Add a cat profile to set a daily household water target."
                : `${subject} ${onTrack ? "on track" : "below 85% of the target"} today: ${average.toFixed(1)} ${unit} / day (target ${target.toFixed(1)} ${unit} / day).`;

            try {
                await webpush.sendNotification({
                    endpoint: subscription.endpoint,
                    keys: { p256dh: subscription.p256dh, auth: subscription.auth }
                }, JSON.stringify({
                    title: "MeowGua water check-in",
                    body,
                    url: "./"
                }));
            } catch (error) {
                const statusCode = error && typeof error === "object" && "statusCode" in error
                    ? (error as { statusCode?: number }).statusCode
                    : undefined;
                if (statusCode === 404 || statusCode === 410) {
                    await supabase.from("water_notification_subscriptions").delete().eq("endpoint", subscription.endpoint);
                    skipped++;
                    continue;
                }
                throw error;
            }

            const { error: updateError } = await supabase
                .from("water_notification_subscriptions")
                .update({ last_sent_local_date: localNow.date })
                .eq("endpoint", subscription.endpoint);
            if (updateError) throw updateError;
            sent++;
        } catch (error) {
            failed++;
            const statusCode = error && typeof error === "object" && "statusCode" in error
                ? (error as { statusCode?: number }).statusCode
                : undefined;
            console.error("Push delivery failed:", {
                statusCode,
                message: error instanceof Error ? error.message : String(error)
            });
        }
    }

    if (sent > 0 || failed > 0) {
        console.log("Water reminder run:", { sent, skipped, failed });
    }
    return Response.json({ sent, skipped, failed });
});
