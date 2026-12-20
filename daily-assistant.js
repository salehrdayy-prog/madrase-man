
// daily-assistant.js
// هسته دستیار روزانه سامانه مدیریت مدرسه
// Node.js ES Modules + PostgreSQL

const VALID_ROLES = ["admin", "teacher"];

function normalizeRole(role) {
  return String(role || "").toLowerCase().trim();
}

function todayInTehran() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function validateActor(actor) {
  const role = normalizeRole(actor?.role);

  if (!VALID_ROLES.includes(role)) {
    throw new Error("دسترسی فقط برای مدیر و معلم مجاز است.");
  }

  if (!actor?.userId || !actor?.schoolId) {
    throw new Error("شناسه کاربر یا مدرسه معتبر نیست.");
  }

  return {
    userId: String(actor.userId),
    schoolId: String(actor.schoolId),
    role
  };
}

function positiveInteger(value, name = "شناسه") {
  const number = Number(value);

  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new Error(`${name} معتبر نیست.`);
  }

  return number;
}

function cleanText(value, maxLength = 1000) {
  return String(value || "").trim().slice(0, maxLength);
}

export async function createDailyAssistantTables(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bale_daily_tasks (
      id BIGSERIAL PRIMARY KEY,
      school_id BIGINT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'teacher')),
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      due_date DATE NOT NULL DEFAULT CURRENT_DATE,
      reminder_at TIMESTAMPTZ,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'completed', 'cancelled')),
      created_by TEXT NOT NULL,
      completed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_daily_tasks_user_date
      ON bale_daily_tasks (school_id, user_id, due_date);

    CREATE INDEX IF NOT EXISTS idx_daily_tasks_status
      ON bale_daily_tasks (school_id, status);

    CREATE TABLE IF NOT EXISTS bale_daily_activity (
      id BIGSERIAL PRIMARY KEY,
      school_id BIGINT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'teacher')),
      activity_type TEXT NOT NULL,
      description TEXT DEFAULT '',
      reference_id TEXT,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_daily_activity_user_date
      ON bale_daily_activity (school_id, user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS bale_notifications (
      id BIGSERIAL PRIMARY KEY,
      school_id BIGINT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'teacher')),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      notification_type TEXT DEFAULT 'general',
      scheduled_at TIMESTAMPTZ,
      reference_id TEXT,
      processing_at TIMESTAMPTZ,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      sent_at TIMESTAMPTZ,
      read_at TIMESTAMPTZ,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent', 'failed', 'cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_daily_notifications_user
      ON bale_notifications (school_id, user_id, created_at DESC);

    ALTER TABLE bale_notifications ADD COLUMN IF NOT EXISTS reference_id TEXT;
    ALTER TABLE bale_notifications ADD COLUMN IF NOT EXISTS processing_at TIMESTAMPTZ;
    ALTER TABLE bale_notifications ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0;

    CREATE INDEX IF NOT EXISTS idx_daily_notifications_due
      ON bale_notifications (status, scheduled_at);

    CREATE INDEX IF NOT EXISTS idx_daily_notifications_reference
      ON bale_notifications (school_id, user_id, reference_id);

    CREATE TABLE IF NOT EXISTS bale_user_preferences (
      id BIGSERIAL PRIMARY KEY,
      school_id BIGINT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'teacher')),
      morning_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      reminder_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      evening_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      morning_time TIME NOT NULL DEFAULT '07:00',
      reminder_time TIME NOT NULL DEFAULT '10:00',
      evening_time TIME NOT NULL DEFAULT '14:00',
      timezone TEXT NOT NULL DEFAULT 'Asia/Tehran',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (school_id, user_id, role)
    );

    ALTER TABLE bale_user_preferences
      DROP CONSTRAINT IF EXISTS bale_user_preferences_school_id_user_id_key;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bale_user_preferences_actor
      ON bale_user_preferences (school_id, user_id, role);

    CREATE TABLE IF NOT EXISTS bale_daily_digest_log (
      id BIGSERIAL PRIMARY KEY,
      school_id BIGINT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'teacher')),
      digest_date DATE NOT NULL,
      digest_type TEXT NOT NULL,
      sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (school_id, user_id, role, digest_date, digest_type)
    );

    ALTER TABLE bale_daily_digest_log
      ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'admin';
    ALTER TABLE bale_daily_digest_log
      DROP CONSTRAINT IF EXISTS bale_daily_digest_log_school_id_user_id_digest_date_digest_type_key;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bale_daily_digest_actor_date_type
      ON bale_daily_digest_log (school_id, user_id, role, digest_date, digest_type);
  `);
}

export async function createDailyTask(pool, actorInput, data) {
  const actor = validateActor(actorInput);
  const title = cleanText(data?.title, 180);
  const description = cleanText(data?.description, 2000);
  const dueDate = data?.dueDate || todayInTehran();

  if (!title) throw new Error("عنوان وظیفه الزامی است.");

  const targetUserId = String(data?.userId || actor.userId);
  const targetRole = normalizeRole(data?.role || actor.role);
  if (!VALID_ROLES.includes(targetRole)) {
    throw new Error("نقش دریافت‌کننده یادآوری معتبر نیست.");
  }

  // معلم فقط برای خودش وظیفه می‌سازد؛ مدیر می‌تواند برای معلمان همان مدرسه وظیفه تعیین کند.
  if (actor.role === "teacher" && (targetUserId !== actor.userId || targetRole !== "teacher")) {
    throw new Error("معلم فقط می‌تواند برای حساب خودش وظیفه ثبت کند.");
  }
  if (actor.role === "admin") {
    if (targetRole === "admin") {
      if (targetUserId !== actor.userId) throw new Error("مدیر فقط می‌تواند برای حساب خودش وظیفه ثبت کند.");
    } else {
      const target = await pool.query(
        "SELECT id FROM teachers WHERE id = $1 AND admin_id = $2",
        [targetUserId, actor.schoolId]
      );
      if (!target.rows.length) throw new Error("معلم انتخاب‌شده متعلق به این مدرسه نیست.");
    }
  }

  const result = await pool.query(
    `INSERT INTO bale_daily_tasks
      (school_id, user_id, role, title, description, due_date,
       reminder_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [actor.schoolId, targetUserId, targetRole, title, description,
     dueDate, data?.reminderAt || null, actor.userId]
  );

  const task = result.rows[0];

  if (data?.reminderAt) {
    await pool.query(
      `INSERT INTO bale_notifications
        (school_id, user_id, role, title, message, notification_type,
         scheduled_at, reference_id, status)
       VALUES ($1, $2, $3, $4, $5, 'task_reminder', $6, $7, 'pending')`,
      [actor.schoolId, targetUserId, targetRole,
       `یادآوری وظیفه: ${title}`,
       description || `زمان انجام وظیفه «${title}» رسیده است.`,
       data.reminderAt, String(task.id)]
    );
  }

  return task;
}

export async function getDailyTasks(pool, actorInput, options = {}) {
  const actor = validateActor(actorInput);
  const date = options.date || todayInTehran();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
    throw new Error("تاریخ وظیفه معتبر نیست.");
  }

  const result = await pool.query(
    `SELECT *
       FROM bale_daily_tasks
      WHERE school_id = $1
        AND user_id = $2
        AND role = $3
        AND due_date = $4
        AND status <> 'cancelled'
      ORDER BY
        CASE status WHEN 'pending' THEN 0 ELSE 1 END,
        created_at DESC`,
    [actor.schoolId, actor.userId, actor.role, date]
  );

  return result.rows;
}

export async function getTaskById(pool, actorInput, taskId) {
  const actor = validateActor(actorInput);

  const result = await pool.query(
    `SELECT *
       FROM bale_daily_tasks
      WHERE id = $1
        AND school_id = $2
        AND user_id = $3
        AND role = $4
      LIMIT 1`,
    [positiveInteger(taskId, "شناسه وظیفه"), actor.schoolId, actor.userId, actor.role]
  );

  return result.rows[0] || null;
}

export async function completeDailyTask(pool, actorInput, taskId) {
  const actor = validateActor(actorInput);

  const result = await pool.query(
    `UPDATE bale_daily_tasks
        SET status = 'completed',
            completed_at = NOW(),
            updated_at = NOW()
      WHERE id = $1
        AND school_id = $2
        AND user_id = $3
        AND role = $4
        AND status = 'pending'
      RETURNING *`,
    [positiveInteger(taskId, "شناسه وظیفه"), actor.schoolId, actor.userId, actor.role]
  );

  if (!result.rows.length) {
    throw new Error("وظیفه پیدا نشد یا قبلاً تکمیل شده است.");
  }

  await pool.query(
    `UPDATE bale_notifications SET status = 'cancelled'
      WHERE school_id = $1 AND user_id = $2 AND role = $3 AND reference_id = $4
        AND notification_type = 'task_reminder' AND status = 'pending'`,
    [actor.schoolId, actor.userId, actor.role, String(taskId)]
  );

  await recordDailyActivity(pool, actor, {
    type: "task_completed",
    description: `وظیفه «${result.rows[0].title}» تکمیل شد.`,
    referenceId: String(taskId)
  });

  return result.rows[0];
}

export async function cancelDailyTask(pool, actorInput, taskId) {
  const actor = validateActor(actorInput);

  const result = await pool.query(
    `UPDATE bale_daily_tasks
        SET status = 'cancelled',
            updated_at = NOW()
      WHERE id = $1
        AND school_id = $2
        AND user_id = $3
        AND role = $4
        AND status = 'pending'
      RETURNING *`,
    [positiveInteger(taskId, "شناسه وظیفه"), actor.schoolId, actor.userId, actor.role]
  );

  if (!result.rows.length) {
    throw new Error("وظیفه قابل لغو پیدا نشد.");
  }

  await pool.query(
    `UPDATE bale_notifications SET status = 'cancelled'
      WHERE school_id = $1 AND user_id = $2 AND role = $3 AND reference_id = $4
        AND notification_type = 'task_reminder' AND status = 'pending'`,
    [actor.schoolId, actor.userId, actor.role, String(taskId)]
  );

  return result.rows[0];
}

export async function recordDailyActivity(pool, actorInput, data) {
  const actor = validateActor(actorInput);
  const type = cleanText(data?.type, 80);

  if (!type) {
    throw new Error("نوع فعالیت مشخص نشده است.");
  }

  const result = await pool.query(
    `INSERT INTO bale_daily_activity
      (school_id, user_id, role, activity_type,
       description, reference_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
     RETURNING *`,
    [
      actor.schoolId,
      actor.userId,
      actor.role,
      type,
      cleanText(data?.description, 1000),
      data?.referenceId || null,
      JSON.stringify(data?.metadata || {})
    ]
  );

  return result.rows[0];
}

export async function getDailyActivity(pool, actorInput, options = {}) {
  const actor = validateActor(actorInput);
  const date = todayInTehran();
  const limit = Math.min(Math.max(Number(options.limit) || 30, 1), 100);

  const result = await pool.query(
    `SELECT *
       FROM bale_daily_activity
      WHERE school_id = $1
        AND user_id = $2
        AND role = $3
        AND created_at >= ($4::date::timestamp AT TIME ZONE 'Asia/Tehran')
        AND created_at < (($4::date + 1)::timestamp AT TIME ZONE 'Asia/Tehran')
      ORDER BY created_at DESC
      LIMIT $5`,
    [actor.schoolId, actor.userId, actor.role, date, limit]
  );

  return result.rows;
}

export async function createNotification(pool, actorInput, data) {
  const actor = validateActor(actorInput);
  const title = cleanText(data?.title, 180);
  const message = cleanText(data?.message, 3000);

  if (!title || !message) {
    throw new Error("عنوان و متن اعلان الزامی است.");
  }

  const targetUserId = String(data?.userId || actor.userId);
  const targetRole = normalizeRole(data?.role || actor.role);
  if (!VALID_ROLES.includes(targetRole)) throw new Error("نقش دریافت‌کننده اعلان معتبر نیست.");
  if (actor.role === "teacher" && (targetRole !== "teacher" || targetUserId !== actor.userId)) {
    throw new Error("معلم فقط می‌تواند برای حساب خودش اعلان ثبت کند.");
  }
  if (actor.role === "admin") {
    if (targetRole === "admin" && targetUserId !== actor.userId) throw new Error("گیرنده اعلان معتبر نیست.");
    if (targetRole === "teacher") {
      const target = await pool.query("SELECT id FROM teachers WHERE id=$1 AND admin_id=$2", [targetUserId, actor.schoolId]);
      if (!target.rows.length) throw new Error("معلم انتخاب‌شده متعلق به این مدرسه نیست.");
    }
  }

  const result = await pool.query(
    `INSERT INTO bale_notifications
      (school_id, user_id, role, title, message,
       notification_type, scheduled_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      actor.schoolId,
      targetUserId,
      targetRole,
      title,
      message,
      cleanText(data?.type || "general", 80),
      data?.scheduledAt || null
    ]
  );

  return result.rows[0];
}

export async function getNotifications(pool, actorInput, options = {}) {
  const actor = validateActor(actorInput);
  const limit = Math.min(Math.max(Number(options.limit) || 30, 1), 100);

  const result = await pool.query(
    `SELECT *
       FROM bale_notifications
      WHERE school_id = $1
        AND user_id = $2
        AND role = $3
        AND status = 'sent'
      ORDER BY created_at DESC
      LIMIT $4`,
    [actor.schoolId, actor.userId, actor.role, limit]
  );

  return result.rows;
}

export async function markNotificationRead(pool, actorInput, notificationId) {
  const actor = validateActor(actorInput);

  const result = await pool.query(
    `UPDATE bale_notifications
        SET read_at = COALESCE(read_at, NOW())
      WHERE id = $1
        AND school_id = $2
        AND user_id = $3
        AND role = $4
        AND status = 'sent'
      RETURNING *`,
    [
      positiveInteger(notificationId, "شناسه اعلان"),
      actor.schoolId,
      actor.userId,
      actor.role
    ]
  );

  if (!result.rows.length) {
    throw new Error("اعلان پیدا نشد.");
  }

  return result.rows[0];
}

export async function getDailyDashboard(pool, actorInput) {
  const actor = validateActor(actorInput);
  const date = todayInTehran();

  const [tasks, activities, notifications] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
         COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
         COUNT(*)::int AS total
       FROM bale_daily_tasks
       WHERE school_id = $1
         AND user_id = $2
         AND role = $3
         AND due_date = $4::date`,
      [actor.schoolId, actor.userId, actor.role, date]
    ),

    pool.query(
      `SELECT COUNT(*)::int AS total
       FROM bale_daily_activity
       WHERE school_id = $1
         AND user_id = $2
         AND role = $3
         AND created_at >= ($4::date::timestamp AT TIME ZONE 'Asia/Tehran')
         AND created_at < (($4::date + 1)::timestamp AT TIME ZONE 'Asia/Tehran')`,
      [actor.schoolId, actor.userId, actor.role, date]
    ),

    pool.query(
      `SELECT COUNT(*)::int AS unread
       FROM bale_notifications
       WHERE school_id = $1
         AND user_id = $2
         AND role = $3
         AND status = 'sent'
         AND read_at IS NULL`,
      [actor.schoolId, actor.userId, actor.role]
    )
  ]);

  return {
    role: actor.role,
    date: todayInTehran(),
    tasks: tasks.rows[0],
    activities: activities.rows[0],
    notifications: notifications.rows[0]
  };
}

export async function getUserPreferences(pool, actorInput) {
  const actor = validateActor(actorInput);

  const result = await pool.query(
    `SELECT *
       FROM bale_user_preferences
      WHERE school_id = $1 AND user_id = $2 AND role = $3
      LIMIT 1`,
    [actor.schoolId, actor.userId, actor.role]
  );

  if (result.rows.length) return result.rows[0];

  const inserted = await pool.query(
    `INSERT INTO bale_user_preferences
      (school_id, user_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (school_id, user_id, role) DO UPDATE
       SET updated_at = NOW()
     RETURNING *`,
    [actor.schoolId, actor.userId, actor.role]
  );

  return inserted.rows[0];
}

export async function updateUserPreferences(pool, actorInput, data) {
  const actor = validateActor(actorInput);

  const allowed = [
    "morning_enabled",
    "reminder_enabled",
    "evening_enabled"
  ];

  const values = {};
  for (const key of allowed) {
    if (typeof data?.[key] === "boolean") {
      values[key] = data[key];
    }
  }

  for (const key of ["morning_time", "reminder_time", "evening_time"]) {
    if (typeof data?.[key] === "string" &&
        /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(data[key])) {
      values[key] = data[key];
    }
  }

  if (typeof data?.timezone === "string" && data.timezone.trim()) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: data.timezone }).format();
      values.timezone = data.timezone;
    } catch {
      throw new Error("منطقه زمانی انتخاب‌شده معتبر نیست.");
    }
  }

  const current = await getUserPreferences(pool, actor);

  const merged = { ...current, ...values };

  const result = await pool.query(
    `UPDATE bale_user_preferences
        SET morning_enabled = $3,
            reminder_enabled = $4,
            evening_enabled = $5,
            morning_time = $6,
            reminder_time = $7,
            evening_time = $8,
            timezone = $9,
            updated_at = NOW()
      WHERE school_id = $1 AND user_id = $2 AND role = $10
      RETURNING *`,
    [
      actor.schoolId,
      actor.userId,
      merged.morning_enabled,
      merged.reminder_enabled,
      merged.evening_enabled,
      merged.morning_time,
      merged.reminder_time,
      merged.evening_time,
      merged.timezone,
      actor.role
    ]
  );

  return result.rows[0];
}

export async function getSchoolDailySummary(pool, actorInput) {
  const actor = validateActor(actorInput);
  const date = todayInTehran();

  if (actor.role !== "admin") {
    throw new Error("این گزارش فقط برای مدیر مدرسه قابل مشاهده است.");
  }

  const [tasks, activities, notifications] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
         COUNT(*) FILTER (WHERE status = 'completed')::int AS completed
       FROM bale_daily_tasks
       WHERE school_id = $1 AND due_date = $2::date`,
      [actor.schoolId, date]
    ),

    pool.query(
      `SELECT role, activity_type, COUNT(*)::int AS total
       FROM bale_daily_activity
       WHERE school_id = $1
         AND created_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Tehran')
         AND created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Tehran')
       GROUP BY role, activity_type
       ORDER BY role, activity_type`,
      [actor.schoolId, date]
    ),

    pool.query(
      `SELECT COUNT(*)::int AS unread
       FROM bale_notifications
       WHERE school_id = $1
         AND status = 'sent'
         AND read_at IS NULL`,
      [actor.schoolId]
    )
  ]);

  return {
    date: todayInTehran(),
    tasks: tasks.rows[0],
    activities: activities.rows,
    unreadNotifications: notifications.rows[0].unread
  };
}