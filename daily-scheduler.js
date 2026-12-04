
// daily-scheduler.js
// زمان‌بند اعلان‌ها و گزارش‌های دستیار روزانه

function getLocalDateTime(timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date());

  const values = Object.fromEntries(
    parts.map(part => [part.type, part.value])
  );

  return {
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour}:${values.minute}`
  };
}

function safeTimeZone(value) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
    return value;
  } catch {
    return "Asia/Tehran";
  }
}

function logError(label, error) {
  console.error(`[DailyScheduler] ${label}:`, error?.message || error);
}

/**
 * sendMessage:
 * async (baleChatId, text) => {}
 *
 * resolveBaleUserId:
 * async ({ userId, schoolId, role }) => baleChatId | null
 *
 * buildDigest:
 * async ({ pool, userId, schoolId, role, type, date, timezone }) => messageText
 */

export function startDailyScheduler({
  pool,
  sendMessage,
  resolveBaleUserId,
  buildDigest,
  runMaintenance = async () => {},
  intervalMs = 60_000
}) {
  if (!pool) throw new Error("pool برای زمان‌بند الزامی است.");
  if (typeof sendMessage !== "function") {
    throw new Error("تابع sendMessage تنظیم نشده است.");
  }
  if (typeof resolveBaleUserId !== "function") {
    throw new Error("تابع resolveBaleUserId تنظیم نشده است.");
  }
  if (typeof buildDigest !== "function") {
    throw new Error("تابع buildDigest تنظیم نشده است.");
  }

  let stopped = false;
  let running = false;
  let timer = null;

  async function sendDueNotifications() {
    // بازیابی اعلان‌هایی که پردازش آن‌ها با خاموش‌شدن ناگهانی سرور نیمه‌کاره مانده است.
    await pool.query(`
      UPDATE bale_notifications
         SET status = 'pending', processing_at = NULL
       WHERE status = 'failed'
         AND processing_at IS NOT NULL
         AND processing_at < NOW() - INTERVAL '5 minutes' 
    `);

    // اعلان با قفل ردیفی claim می‌شود؛ وضعیت sent فقط بعد از ارسال موفق ثبت می‌شود.
    const claimed = await pool.query(`
      WITH due AS (
        SELECT n.id
          FROM bale_notifications n
          JOIN bale_account_links l
            ON l.school_id=n.school_id AND l.user_id=n.user_id AND l.role=n.role
         WHERE n.status = 'pending'
           AND (n.scheduled_at IS NULL OR n.scheduled_at <= NOW())
           AND (n.role='admin' OR EXISTS (
             SELECT 1 FROM teachers t
             WHERE t.id::text=n.user_id AND t.admin_id=n.school_id
               AND COALESCE(t.is_active, TRUE)=TRUE
           ))
         ORDER BY COALESCE(n.scheduled_at,NOW()) ASC
         FOR UPDATE OF n SKIP LOCKED
         LIMIT 50
      )
      UPDATE bale_notifications n
         SET status = 'failed',
             processing_at = NOW(),
             attempt_count = attempt_count + 1
        FROM due
       WHERE n.id = due.id
      RETURNING n.*
    `);

    for (const notification of claimed.rows) {
      try {
        const chatId = await resolveBaleUserId({
          userId: notification.user_id,
          schoolId: notification.school_id,
          role: notification.role
        });

        if (!chatId) throw new Error("شناسه گفت‌وگوی بله کاربر پیدا نشد.");

        const message = `🔔 ${notification.title}\n\n${notification.message}`;
        await sendMessage(chatId, message);

        await pool.query(
          `UPDATE bale_notifications
              SET status = 'sent', sent_at = NOW(), processing_at = NULL
            WHERE id = $1 AND status = 'failed'`,
          [notification.id]
        );
      } catch (error) {
        logError(`ارسال اعلان ${notification.id}`, error);

        // تا پنج بار تلاش مجدد انجام می‌شود؛ بعد از آن اعلان ناموفق باقی می‌ماند.
        if (Number(notification.attempt_count || 0) >= 5) {
          await pool.query(
            `UPDATE bale_notifications
                SET status = 'failed', processing_at = NULL
              WHERE id = $1 AND status = 'failed'`,
            [notification.id]
          );
        } else {
          await pool.query(
            `UPDATE bale_notifications
                SET status = 'pending',
                    processing_at = NULL,
                    scheduled_at = NOW() + INTERVAL '2 minutes'
              WHERE id = $1 AND status = 'failed'`,
            [notification.id]
          );
        }
      }
    }
  }

  async function sendDigestForUser(user, type, date) {
    const timeZone = safeTimeZone(user.timezone);
    const local = getLocalDateTime(timeZone);

    const enabledKey = {
      morning: "morning_enabled",
      reminder: "reminder_enabled",
      evening: "evening_enabled"
    }[type];

    const timeKey = {
      morning: "morning_time",
      reminder: "reminder_time",
      evening: "evening_time"
    }[type];

    if (!user[enabledKey]) return;
    if (user[timeKey]?.slice(0, 5) !== local.time) return;

    const inserted = await pool.query(
      `INSERT INTO bale_daily_digest_log
        (school_id, user_id, role, digest_date, digest_type)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (school_id, user_id, role, digest_date, digest_type)
       DO NOTHING
       RETURNING id`,
      [user.school_id, user.user_id, user.role, local.date, type]
    );

    if (!inserted.rows.length) return;

    try {
      const chatId = await resolveBaleUserId({
        userId: user.user_id,
        schoolId: user.school_id,
        role: user.role
      });

      if (!chatId) {
        throw new Error("شناسه گفت‌وگوی بله پیدا نشد.");
      }

      const message = await buildDigest({
        pool,
        userId: user.user_id,
        schoolId: user.school_id,
        role: user.role,
        type,
        date: local.date,
        timezone
      });

      if (message) {
        await sendMessage(chatId, message);
      }
    } catch (error) {
      logError(`گزارش ${type} برای ${user.user_id}`, error);

      // در صورت خطا امکان تلاش مجدد در اجرای بعدی وجود داشته باشد.
      await pool.query(
        `DELETE FROM bale_daily_digest_log
          WHERE id = $1`,
        [inserted.rows[0].id]
      );
    }
  }

  async function sendDailyDigests() {
    const result = await pool.query(`
      SELECT p.school_id, p.user_id, p.role,
             p.morning_enabled, p.reminder_enabled, p.evening_enabled,
             p.morning_time, p.reminder_time, p.evening_time, p.timezone
      FROM bale_user_preferences p
      WHERE EXISTS (
        SELECT 1 FROM bale_account_links l
         WHERE l.school_id=p.school_id AND l.user_id=p.user_id AND l.role=p.role
      )
        AND (p.role='admin' OR EXISTS (
          SELECT 1 FROM teachers t
          WHERE t.id::text=p.user_id AND t.admin_id=p.school_id
            AND COALESCE(t.is_active, TRUE)=TRUE
        ))
    `);

    for (const user of result.rows) {
      if (stopped) return;

      for (const type of ["morning", "reminder", "evening"]) {
        await sendDigestForUser(
          user,
          type,
          getLocalDateTime(safeTimeZone(user.timezone)).date
        );
      }
    }
  }

  async function runOnce() {
    if (stopped || running) return;

    running = true;

    try {
      try {
        await runMaintenance();
      } catch (error) {
        logError("وظایف نگهداری زمان‌بند", error);
      }
      await sendDueNotifications();
      await sendDailyDigests();
    } catch (error) {
      logError("اجرای زمان‌بند", error);
    } finally {
      running = false;
    }
  }

  timer = setInterval(runOnce, intervalMs);

  // اجرای اولیه بدون انتظار برای اولین بازه زمانی
  runOnce().catch(error => logError("اجرای اولیه", error));

  return {
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },

    async runNow() {
      await runOnce();
    }
  };
}
