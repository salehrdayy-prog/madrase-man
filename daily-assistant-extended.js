// daily-assistant-extended.js
// قابلیت‌های تکمیلی بک‌اند دستیار روزانه مدرسه
// Node.js ES Modules + PostgreSQL

import express from "express";
import { createNotification } from "./daily-assistant.js";

const VALID_ROLES = new Set(["admin", "teacher"]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function actorOf(actor) {
  const role = String(actor?.role || "").toLowerCase();
  if (!VALID_ROLES.has(role) || !actor?.userId || !actor?.schoolId) {
    const error = new Error("اطلاعات کاربر احراز هویت‌شده معتبر نیست.");
    error.status = 401;
    throw error;
  }
  return { userId: String(actor.userId), schoolId: String(actor.schoolId), role };
}

function idOf(value, label = "شناسه") {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) {
    const error = new Error(`${label} معتبر نیست.`);
    error.status = 400;
    throw error;
  }
  return id;
}

function textOf(value, max = 500) {
  return String(value ?? "").trim().slice(0, max);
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

function dateOf(value, fallback) {
  const valueText = String(value || fallback || "").slice(0, 10);
  if (!DATE_RE.test(valueText)) {
    const error = new Error("تاریخ باید با قالب YYYY-MM-DD ارسال شود.");
    error.status = 400;
    throw error;
  }
  const parsed = new Date(`${valueText}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== valueText) {
    const error = new Error("تاریخ واردشده معتبر نیست.");
    error.status = 400;
    throw error;
  }
  return valueText;
}

function rangeOf(period, from, to, referenceDate) {
  if (!["daily", "weekly", "monthly", "yearly"].includes(String(period))) {
    throw Object.assign(new Error("بازه گزارش معتبر نیست."), { status: 400 });
  }
  if (from || to) {
    const start = dateOf(from, referenceDate || todayInTehran());
    const end = dateOf(to, start);
    if (end < start) throw Object.assign(new Error("تاریخ پایان نمی‌تواند قبل از تاریخ شروع باشد."), { status: 400 });
    return { from: start, to: end };
  }
  const reference = new Date(`${dateOf(referenceDate, todayInTehran())}T12:00:00.000Z`);
  const start = new Date(reference);
  const end = new Date(reference);
  if (period === "weekly") {
    const mondayOffset = (reference.getUTCDay() + 6) % 7;
    start.setUTCDate(reference.getUTCDate() - mondayOffset);
    // پایان هفته باید از خود تاریخ شروع ساخته شود؛ وگرنه هفته‌ای که
    // از ماه قبل آغاز می‌شود ممکن است به‌اشتباه تا انتهای ماه جاری کشیده شود.
    end.setTime(start.getTime());
    end.setUTCDate(start.getUTCDate() + 6);
  } else if (period === "monthly") {
    start.setUTCDate(1);
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
  } else if (period === "yearly") {
    start.setUTCMonth(0, 1);
    end.setUTCMonth(11, 31);
  } else if (period !== "daily") {
    throw Object.assign(new Error("بازه گزارش معتبر نیست."), { status: 400 });
  }
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

export async function createDailyAssistantExtendedTables(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bale_class_schedules (
      id BIGSERIAL PRIMARY KEY,
      school_id BIGINT NOT NULL,
      class_id BIGINT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      teacher_id BIGINT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
      weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6),
      title TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      starts_at TIME NOT NULL,
      ends_at TIME NOT NULL,
      room TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (ends_at > starts_at)
    );
    CREATE INDEX IF NOT EXISTS idx_bale_class_schedules_school_day
      ON bale_class_schedules(school_id, weekday, starts_at);

    CREATE TABLE IF NOT EXISTS bale_school_calendar (
      id BIGSERIAL PRIMARY KEY,
      school_id BIGINT NOT NULL,
      created_by TEXT NOT NULL,
      created_by_role TEXT NOT NULL CHECK (created_by_role IN ('admin','teacher')),
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL DEFAULT 'general',
      starts_at TIMESTAMPTZ NOT NULL,
      ends_at TIMESTAMPTZ,
      all_day BOOLEAN NOT NULL DEFAULT FALSE,
      class_id BIGINT REFERENCES classes(id) ON DELETE CASCADE,
      visibility TEXT NOT NULL DEFAULT 'school' CHECK (visibility IN ('school','class','staff')),
      reminder_at TIMESTAMPTZ,
      reminder_queued_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE bale_school_calendar ADD COLUMN IF NOT EXISTS reminder_at TIMESTAMPTZ;
    ALTER TABLE bale_school_calendar ADD COLUMN IF NOT EXISTS reminder_queued_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS idx_bale_school_calendar_dates
      ON bale_school_calendar(school_id, starts_at, ends_at);
    CREATE INDEX IF NOT EXISTS idx_bale_school_calendar_reminders
      ON bale_school_calendar(reminder_at) WHERE reminder_at IS NOT NULL AND reminder_queued_at IS NULL;

    CREATE TABLE IF NOT EXISTS bale_calendar_reminder_log (
      id BIGSERIAL PRIMARY KEY,
      event_id BIGINT NOT NULL REFERENCES bale_school_calendar(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','teacher')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(event_id,user_id,role)
    );

    CREATE TABLE IF NOT EXISTS bale_attendance_reminder_settings (
      school_id BIGINT NOT NULL,
      teacher_id BIGINT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      reminder_time TIME NOT NULL DEFAULT '08:00',
      weekdays SMALLINT[] NOT NULL DEFAULT ARRAY[6,0,1,2,3]::SMALLINT[],
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (school_id, teacher_id)
    );

    CREATE TABLE IF NOT EXISTS bale_attendance_reminder_log (
      id BIGSERIAL PRIMARY KEY,
      school_id BIGINT NOT NULL,
      teacher_id BIGINT NOT NULL,
      class_id BIGINT NOT NULL,
      reminder_date DATE NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (school_id, teacher_id, class_id, reminder_date)
    );

    -- ثبت خودکار فعالیت‌های آموزشی برای ساخت گزارش‌های روزانه و عملکرد معلمان
    CREATE OR REPLACE FUNCTION bale_log_school_activity() RETURNS trigger AS $$
    DECLARE v_teacher_id BIGINT; v_school_id BIGINT; v_description TEXT; v_type TEXT;
    BEGIN
      IF TG_TABLE_NAME IN ('attendance','grades') THEN
        SELECT c.teacher_id,t.admin_id INTO v_teacher_id,v_school_id
          FROM classes c JOIN teachers t ON t.id=c.teacher_id WHERE c.id=NEW.class_id;
        IF TG_TABLE_NAME='attendance' THEN
          v_type := 'attendance_recorded';
          v_description := 'ثبت/به‌روزرسانی حضور و غیاب دانش‌آموز';
        ELSE
          v_type := 'grade_recorded';
          v_description := 'ثبت نمره دانش‌آموز';
        END IF;
      ELSE
        v_teacher_id := NEW.teacher_id;
        SELECT admin_id INTO v_school_id FROM teachers WHERE id=v_teacher_id;
        IF TG_TABLE_NAME='assignments' THEN
          v_type := 'assignment_created'; v_description := 'ایجاد تکلیف جدید';
        ELSE
          v_type := 'event_created'; v_description := 'ثبت رویداد آموزشی';
        END IF;
      END IF;
      IF v_teacher_id IS NOT NULL AND v_school_id IS NOT NULL THEN
        INSERT INTO bale_daily_activity(school_id,user_id,role,activity_type,description,reference_id,metadata)
        VALUES(v_school_id,v_teacher_id::text,'teacher',v_type,v_description,NEW.id::text,
          jsonb_build_object('sourceTable',TG_TABLE_NAME,'classId',CASE WHEN TG_TABLE_NAME IN ('attendance','grades') THEN NEW.class_id ELSE NULL END));
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS trg_bale_log_attendance ON attendance;
    CREATE TRIGGER trg_bale_log_attendance AFTER INSERT OR UPDATE ON attendance
      FOR EACH ROW EXECUTE FUNCTION bale_log_school_activity();
    DROP TRIGGER IF EXISTS trg_bale_log_grades ON grades;
    CREATE TRIGGER trg_bale_log_grades AFTER INSERT ON grades
      FOR EACH ROW EXECUTE FUNCTION bale_log_school_activity();
    DROP TRIGGER IF EXISTS trg_bale_log_assignments ON assignments;
    CREATE TRIGGER trg_bale_log_assignments AFTER INSERT ON assignments
      FOR EACH ROW EXECUTE FUNCTION bale_log_school_activity();
    DROP TRIGGER IF EXISTS trg_bale_log_events ON events;
    CREATE TRIGGER trg_bale_log_events AFTER INSERT ON events
      FOR EACH ROW EXECUTE FUNCTION bale_log_school_activity();
  `);
}

async function assertTeacherSchool(pool, schoolId, teacherId) {
  const result = await pool.query(
    "SELECT id FROM teachers WHERE id = $1 AND admin_id = $2",
    [idOf(teacherId, "شناسه معلم"), schoolId]
  );
  if (!result.rows.length) throw Object.assign(new Error("معلم متعلق به این مدرسه نیست."), { status: 404 });
}

async function assertClassAccess(pool, actor, classId) {
  const sql = actor.role === "admin"
    ? `SELECT c.id, c.teacher_id FROM classes c JOIN teachers t ON t.id=c.teacher_id WHERE c.id=$1 AND t.admin_id=$2`
    : `SELECT c.id, c.teacher_id FROM classes c JOIN teachers t ON t.id=c.teacher_id WHERE c.id=$1 AND t.admin_id=$2 AND c.teacher_id=$3`;
  const params = actor.role === "admin"
    ? [idOf(classId, "شناسه کلاس"), actor.schoolId]
    : [idOf(classId, "شناسه کلاس"), actor.schoolId, actor.userId];
  const result = await pool.query(sql, params);
  if (!result.rows.length) throw Object.assign(new Error("کلاس پیدا نشد یا به آن دسترسی ندارید."), { status: 404 });
  return result.rows[0];
}

export async function getClassSchedule(pool, actorInput, options = {}) {
  const actor = actorOf(actorInput);
  const weekday = options.weekday === undefined ? null : Number(options.weekday);
  if (weekday !== null && (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)) {
    throw Object.assign(new Error("روز هفته معتبر نیست."), { status: 400 });
  }
  const values = [actor.schoolId];
  let where = "s.school_id = $1";
  if (actor.role === "teacher") { values.push(actor.userId); where += ` AND s.teacher_id = $${values.length}`; }
  if (options.classId) {
    await assertClassAccess(pool, actor, options.classId);
    values.push(idOf(options.classId, "شناسه کلاس"));
    where += ` AND s.class_id = $${values.length}`;
  }
  if (weekday !== null) { values.push(weekday); where += ` AND s.weekday = $${values.length}`; }
  const result = await pool.query(
    `SELECT s.*, c.name AS class_name, t.username AS teacher_name
       FROM bale_class_schedules s
       JOIN classes c ON c.id=s.class_id
       JOIN teachers t ON t.id=s.teacher_id
      WHERE ${where}
      ORDER BY s.weekday, s.starts_at`, values
  );
  return result.rows;
}

export async function saveClassSchedule(pool, actorInput, data, scheduleId = null) {
  const actor = actorOf(actorInput);
  const classId = idOf(data?.classId, "شناسه کلاس");
  const cls = await assertClassAccess(pool, actor, classId);
  const weekday = Number(data?.weekday);
  const startsAt = textOf(data?.startsAt, 8);
  const endsAt = textOf(data?.endsAt, 8);
  const title = textOf(data?.title || data?.subject, 160);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6 || !/^\d{2}:\d{2}$/.test(startsAt) || !/^\d{2}:\d{2}$/.test(endsAt) || endsAt <= startsAt || !title) {
    throw Object.assign(new Error("روز، عنوان و ساعت شروع و پایان را درست وارد کنید."), { status: 400 });
  }
  const teacherId = String(cls.teacher_id);
  await assertTeacherSchool(pool, actor.schoolId, teacherId);
  const overlap = await pool.query(
    `SELECT id FROM bale_class_schedules
      WHERE school_id=$1 AND weekday=$2
        AND (teacher_id=$3 OR class_id=$4)
        AND starts_at < $6::time AND ends_at > $5::time
        AND ($7::bigint IS NULL OR id<>$7::bigint)
      LIMIT 1`,
    [actor.schoolId, weekday, teacherId, classId, startsAt, endsAt, scheduleId ? idOf(scheduleId) : null]
  );
  if (overlap.rows.length) throw Object.assign(new Error("این بازه زمانی با برنامه قبلی معلم یا کلاس تداخل دارد."), { status: 409 });
  const params = [actor.schoolId, classId, teacherId, weekday, title, textOf(data?.subject || title, 160), startsAt, endsAt, textOf(data?.room, 100), textOf(data?.notes, 1000)];
  if (scheduleId) {
    const existing = await pool.query(
      `SELECT id FROM bale_class_schedules WHERE id=$1 AND school_id=$2
       AND ($3='admin' OR teacher_id=$4)`,
      [idOf(scheduleId), actor.schoolId, actor.role, actor.userId]
    );
    if (!existing.rows.length) throw Object.assign(new Error("جلسه برنامه پیدا نشد یا دسترسی ندارید."), { status: 404 });
    params.push(idOf(scheduleId));
    const result = await pool.query(
      `UPDATE bale_class_schedules SET class_id=$2, teacher_id=$3, weekday=$4, title=$5, subject=$6,
       starts_at=$7, ends_at=$8, room=$9, notes=$10, updated_at=NOW()
       WHERE school_id=$1 AND id=$11 RETURNING *`, params
    );
    if (!result.rows.length) throw Object.assign(new Error("جلسه برنامه پیدا نشد."), { status: 404 });
    return result.rows[0];
  }
  const result = await pool.query(
    `INSERT INTO bale_class_schedules(school_id,class_id,teacher_id,weekday,title,subject,starts_at,ends_at,room,notes)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, params
  );
  return result.rows[0];
}

export async function deleteClassSchedule(pool, actorInput, scheduleId) {
  const actor = actorOf(actorInput);
  const result = await pool.query(
    `DELETE FROM bale_class_schedules s
      WHERE s.id=$1 AND s.school_id=$2
        AND ($3='admin' OR s.teacher_id=$4) RETURNING s.id`,
    [idOf(scheduleId), actor.schoolId, actor.role, actor.userId]
  );
  if (!result.rows.length) throw Object.assign(new Error("جلسه پیدا نشد یا دسترسی ندارید."), { status: 404 });
  return { id: result.rows[0].id };
}

export async function getCalendarEvents(pool, actorInput, options = {}) {
  const actor = actorOf(actorInput);
  // نمایش عادی از امروز شروع می‌شود؛ بازه‌ای که صریحاً درخواست شده
  // می‌تواند شامل روزهای گذشته باشد تا گزارش هفته و ماه اخیر درست کار کند.
  const today = todayInTehran();
  const from = dateOf(options.from, today);
  const to = dateOf(options.to, "2099-12-31");
  if (to < from) return [];
  const values = [actor.schoolId, from, to, actor.userId, actor.role];
  let access = "(e.visibility='school' OR e.visibility='staff')";
  if (actor.role === "teacher") {
    access = `(e.visibility IN ('school','staff') OR (e.visibility='class' AND e.class_id IN (SELECT c.id FROM classes c WHERE c.teacher_id=$4)) OR e.created_by=$4)`;
  } else access = "TRUE";
  if (options.classId) {
    await assertClassAccess(pool, actor, options.classId);
    values.push(idOf(options.classId));
    access += ` AND (e.class_id IS NULL OR e.class_id=$${values.length})`;
  }
  const result = await pool.query(
    `SELECT e.*, c.name AS class_name FROM bale_school_calendar e
      LEFT JOIN classes c ON c.id=e.class_id
      LEFT JOIN bale_user_preferences pref ON pref.school_id=e.school_id AND pref.user_id=$4 AND pref.role=$5
      WHERE e.school_id=$1
        AND (e.starts_at AT TIME ZONE COALESCE(pref.timezone,'Asia/Tehran'))::date <= $3::date
        AND (COALESCE(e.ends_at,e.starts_at) AT TIME ZONE COALESCE(pref.timezone,'Asia/Tehran'))::date >= $2::date
        AND ${access}
      ORDER BY e.starts_at`, values
  );
  return result.rows;
}

export async function saveCalendarEvent(pool, actorInput, data, eventId = null) {
  const actor = actorOf(actorInput);
  if (actor.role !== "admin") throw Object.assign(new Error("ثبت و مدیریت رویدادهای سراسری فقط برای مدیر مجاز است."), { status: 403 });
  const title = textOf(data?.title, 180);
  if (!title) throw Object.assign(new Error("عنوان رویداد الزامی است."), { status: 400 });
  const startsAt = new Date(data?.startsAt);
  const endsAt = data?.endsAt ? new Date(data.endsAt) : null;
  if (Number.isNaN(startsAt.getTime()) || (endsAt && (Number.isNaN(endsAt.getTime()) || endsAt < startsAt))) {
    throw Object.assign(new Error("زمان شروع یا پایان رویداد معتبر نیست."), { status: 400 });
  }
  let classId = data?.classId ? idOf(data.classId) : null;
  if (classId) await assertClassAccess(pool, actor, classId);
  const visibility = classId ? "class" : (data?.visibility === "staff" ? "staff" : "school");
  const reminderMinutes = data?.reminderMinutes === null || data?.reminderMinutes === undefined || data?.reminderMinutes === ""
    ? null : Number(data.reminderMinutes);
  if (reminderMinutes !== null && (!Number.isInteger(reminderMinutes) || reminderMinutes < 0 || reminderMinutes > 10080)) {
    throw Object.assign(new Error("زمان یادآوری رویداد باید بین صفر تا ۱۰۰۸۰ دقیقه باشد."), { status: 400 });
  }
  const reminderAt = reminderMinutes === null ? null : new Date(startsAt.getTime() - reminderMinutes * 60_000).toISOString();
  const params = [actor.schoolId, actor.userId, actor.role, title, textOf(data?.description, 3000), textOf(data?.type || "general", 60), startsAt.toISOString(), endsAt?.toISOString() || null, Boolean(data?.allDay), classId, visibility, reminderAt];
  if (eventId) {
    params.push(idOf(eventId));
    const result = await pool.query(
      `UPDATE bale_school_calendar SET title=$4,description=$5,event_type=$6,starts_at=$7,ends_at=$8,
       all_day=$9,class_id=$10,visibility=$11,reminder_at=$12,reminder_queued_at=NULL,updated_at=NOW()
       WHERE school_id=$1 AND id=$13 RETURNING *`, params
    );
    if (!result.rows.length) throw Object.assign(new Error("رویداد پیدا نشد."), { status: 404 });
    return result.rows[0];
  }
  const result = await pool.query(
    `INSERT INTO bale_school_calendar(school_id,created_by,created_by_role,title,description,event_type,starts_at,ends_at,all_day,class_id,visibility,reminder_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, params
  );
  return result.rows[0];
}

export async function deleteCalendarEvent(pool, actorInput, eventId) {
  const actor = actorOf(actorInput);
  if (actor.role !== "admin") throw Object.assign(new Error("حذف رویداد فقط برای مدیر مجاز است."), { status: 403 });
  const result = await pool.query("DELETE FROM bale_school_calendar WHERE id=$1 AND school_id=$2 RETURNING id", [idOf(eventId), actor.schoolId]);
  if (!result.rows.length) throw Object.assign(new Error("رویداد پیدا نشد."), { status: 404 });
  return { id: result.rows[0].id };
}

export async function updateAttendanceReminderSettings(pool, actorInput, data) {
  const actor = actorOf(actorInput);
  if (actor.role !== "teacher") throw Object.assign(new Error("تنظیم یادآور حضور و غیاب از این بخش برای معلم انجام می‌شود."), { status: 403 });
  const time = textOf(data?.reminderTime || "08:00", 5);
  if (!/^\d{2}:\d{2}$/.test(time)) throw Object.assign(new Error("ساعت یادآوری معتبر نیست."), { status: 400 });
  const weekdays = Array.isArray(data?.weekdays) ? [...new Set(data.weekdays.map(Number))] : [6,0,1,2,3];
  if (weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw Object.assign(new Error("روزهای هفته معتبر نیستند."), { status: 400 });
  const result = await pool.query(
    `INSERT INTO bale_attendance_reminder_settings(school_id,teacher_id,enabled,reminder_time,weekdays)
     VALUES($1,$2,$3,$4,$5::smallint[])
     ON CONFLICT(school_id,teacher_id) DO UPDATE SET enabled=EXCLUDED.enabled,reminder_time=EXCLUDED.reminder_time,
       weekdays=EXCLUDED.weekdays,updated_at=NOW() RETURNING *`,
    [actor.schoolId, actor.userId, data?.enabled !== false, time, weekdays]
  );
  return result.rows[0];
}

export async function getAttendanceReminderSettings(pool, actorInput) {
  const actor = actorOf(actorInput);
  if (actor.role !== "teacher") throw Object.assign(new Error("این تنظیمات مخصوص معلمان است."), { status: 403 });
  const result = await pool.query(
    `INSERT INTO bale_attendance_reminder_settings(school_id,teacher_id)
     VALUES($1,$2) ON CONFLICT(school_id,teacher_id) DO UPDATE SET teacher_id=EXCLUDED.teacher_id
     RETURNING *`,
    [actor.schoolId, actor.userId]
  );
  return result.rows[0];
}

// توسط زمان‌بند اجرا می‌شود؛ برای هر کلاس دارای برنامه امروز که حضور و غیابش ثبت نشده، یک یادآور یکتا می‌سازد.
export async function queueMissingAttendanceReminders(pool) {
  // تنظیمات یادآوری در این نسخه به‌ازای هر معلم ذخیره می‌شود، نه هر کلاس.
  // بنابراین کلاس‌ها باید از جدول classes بر اساس teacher_id استخراج شوند؛
  // خواندن s.class_id باعث خطای 42703 در دیتابیس‌های فعلی می‌شد.
  const result = await pool.query(`
    WITH local_day AS (
      SELECT s.school_id,s.teacher_id,s.reminder_time,s.weekdays,
             (NOW() AT TIME ZONE COALESCE(p.timezone,'Asia/Tehran'))::date AS today,
             EXTRACT(DOW FROM NOW() AT TIME ZONE COALESCE(p.timezone,'Asia/Tehran'))::int AS dow,
             (NOW() AT TIME ZONE COALESCE(p.timezone,'Asia/Tehran'))::time AS local_time
        FROM bale_attendance_reminder_settings s
        LEFT JOIN bale_user_preferences p ON p.school_id=s.school_id AND p.user_id=s.teacher_id::text AND p.role='teacher'
       WHERE s.enabled=TRUE
    ), eligible AS (
      SELECT d.school_id,d.teacher_id,c.id AS class_id,d.today,c.name AS class_name
        FROM local_day d
        JOIN teachers t ON t.id=d.teacher_id AND t.admin_id=d.school_id
        JOIN classes c ON c.teacher_id=d.teacher_id
       WHERE d.dow::smallint=ANY(d.weekdays)
         AND d.local_time >= d.reminder_time
         AND COALESCE(t.is_active, TRUE)=TRUE
         AND (SELECT COUNT(*) FROM attendance a WHERE a.class_id=c.id AND a.date=d.today::text)
             < (SELECT COUNT(*) FROM students st WHERE st.class_id=c.id)
         AND EXISTS (
           SELECT 1 FROM bale_account_links l
            WHERE l.school_id=d.school_id AND l.user_id=d.teacher_id::text AND l.role='teacher'
         )
    ), inserted AS (
      INSERT INTO bale_attendance_reminder_log(school_id,teacher_id,class_id,reminder_date)
      SELECT school_id,teacher_id,class_id,today FROM eligible
      ON CONFLICT DO NOTHING RETURNING school_id,teacher_id,class_id,reminder_date
    )
    INSERT INTO bale_notifications(school_id,user_id,role,title,message,notification_type,scheduled_at,reference_id,status)
    SELECT i.school_id,i.teacher_id::text,'teacher','یادآوری ثبت حضور و غیاب',
           'برای کلاس «'||c.name||'» هنوز حضور و غیاب امروز ثبت نشده است.',
           'attendance_reminder',NOW(),'class:'||i.class_id||':'||i.reminder_date,'pending'
      FROM inserted i JOIN classes c ON c.id=i.class_id
    RETURNING id
  `);
  return result.rowCount || 0;
}

export async function queueCalendarEventReminders(pool) {
  const result = await pool.query(`
    WITH due AS (
      SELECT id,school_id,title,description,visibility,class_id
        FROM bale_school_calendar
       WHERE reminder_at IS NOT NULL AND reminder_at<=NOW() AND reminder_queued_at IS NULL
       ORDER BY reminder_at
       FOR UPDATE SKIP LOCKED LIMIT 50
    ), recipients AS (
      SELECT d.id AS event_id,d.school_id,d.title,d.description,l.user_id,l.role
        FROM due d JOIN bale_account_links l ON l.school_id=d.school_id
       WHERE (
             d.visibility IN ('school','staff')
             OR (d.visibility='class' AND l.role='admin')
             OR (d.visibility='class' AND l.role='teacher' AND l.user_id IN
                 (SELECT c.teacher_id::text FROM classes c WHERE c.id=d.class_id))
       )
         AND (
             l.role='admin'
             OR EXISTS (
               SELECT 1 FROM teachers t
                WHERE t.id::text=l.user_id
                  AND t.admin_id=l.school_id
                  AND COALESCE(t.is_active, TRUE)=TRUE
             )
         )
    ), logged AS (
      INSERT INTO bale_calendar_reminder_log(event_id,user_id,role)
      SELECT event_id,user_id,role FROM recipients
      ON CONFLICT(event_id,user_id,role) DO NOTHING
      RETURNING event_id,user_id,role
    ), notified AS (
      INSERT INTO bale_notifications(school_id,user_id,role,title,message,notification_type,scheduled_at,reference_id,status)
      SELECT r.school_id,r.user_id,r.role,'یادآوری رویداد مدرسه',
             r.title || CASE WHEN COALESCE(r.description,'')='' THEN '' ELSE E'\n' || r.description END,
             'calendar_reminder',NOW(),'calendar:'||r.event_id,'pending'
        FROM recipients r JOIN logged l ON l.event_id=r.event_id AND l.user_id=r.user_id AND l.role=r.role
      RETURNING id
    ), updated AS (
      UPDATE bale_school_calendar e SET reminder_queued_at=NOW()
       FROM due d
      WHERE e.id=d.id
        AND EXISTS (SELECT 1 FROM recipients r WHERE r.event_id=e.id)
      RETURNING e.id
    )
    SELECT COUNT(*)::int AS queued FROM notified
  `);
  return Number(result.rows[0]?.queued || 0);
}

export async function getSchoolReport(pool, actorInput, options = {}) {
  const actor = actorOf(actorInput);
  const period = String(options.period || "daily");
  const { from, to } = rangeOf(period, options.from, options.to, options.date);
  const values = [actor.schoolId, from, to];
  let teacherFilter = "";
  if (actor.role === "teacher") {
    values.push(actor.userId);
    teacherFilter = ` AND t.id=$${values.length}`;
  }
  const [classes, attendance, grades, assignments, activities] = await Promise.all([
    pool.query(
      `SELECT c.id AS class_id,c.name AS class_name,c.subject,t.id AS teacher_id,t.username AS teacher_name,
              COUNT(DISTINCT s.id)::int AS students_count
         FROM classes c JOIN teachers t ON t.id=c.teacher_id
         LEFT JOIN students s ON s.class_id=c.id
        WHERE t.admin_id=$1 ${teacherFilter}
        GROUP BY c.id,c.name,c.subject,t.id,t.username ORDER BY c.name`, values
    ),
    pool.query(
      `SELECT c.id AS class_id,c.name AS class_name,a.status,COUNT(*)::int AS total
         FROM attendance a JOIN classes c ON c.id=a.class_id JOIN teachers t ON t.id=c.teacher_id
        WHERE t.admin_id=$1 AND a.date >= $2 AND a.date <= $3 ${teacherFilter}
        GROUP BY c.id,c.name,a.status ORDER BY c.name,a.status`, values
    ),
    pool.query(
      `SELECT c.id AS class_id,c.name AS class_name,COUNT(g.id)::int AS grades_count,
              ROUND(AVG(g.grade)::numeric,2) AS average_grade,MIN(g.grade) AS min_grade,MAX(g.grade) AS max_grade
         FROM grades g JOIN classes c ON c.id=g.class_id JOIN teachers t ON t.id=c.teacher_id
        WHERE t.admin_id=$1 AND g.date >= $2 AND g.date <= $3 ${teacherFilter}
        GROUP BY c.id,c.name ORDER BY c.name`, values
    ),
    pool.query(
      `SELECT COUNT(*)::int AS total FROM assignments a JOIN teachers t ON t.id=a.teacher_id
        WHERE t.admin_id=$1 AND a.created_at::date BETWEEN $2::date AND $3::date ${teacherFilter}`,
      values
    ),
    pool.query(
      `SELECT role,activity_type,COUNT(*)::int AS total FROM bale_daily_activity
        WHERE school_id=$1 AND created_at::date BETWEEN $2::date AND $3::date
          ${actor.role === "teacher" ? "AND user_id=$4" : ""}
        GROUP BY role,activity_type ORDER BY role,activity_type`, values
    )
  ]);
  const attendanceTotals = {};
  for (const row of attendance.rows) attendanceTotals[row.status] = (attendanceTotals[row.status] || 0) + Number(row.total);
  const totalStudents = classes.rows.reduce((sum, row) => sum + Number(row.students_count || 0), 0);
  const attendanceCount = Object.values(attendanceTotals).reduce((sum, n) => sum + n, 0);
  const gradeCount = grades.rows.reduce((sum, row) => sum + Number(row.grades_count || 0), 0);
  const overallAverage = gradeCount
    ? Number((grades.rows.reduce((sum, row) => sum + (Number(row.average_grade || 0) * Number(row.grades_count || 0)), 0) / gradeCount).toFixed(2))
    : null;
  return {
    period, from, to,
    overview: {
      classes: classes.rows.length,
      students: totalStudents,
      attendanceRecords: attendanceCount,
      attendanceRate: attendanceCount ? Number(((((attendanceTotals.present || 0) + (attendanceTotals["حاضر"] || 0)) / attendanceCount) * 100).toFixed(1)) : null,
      assignmentsCreated: Number(assignments.rows[0]?.total || 0),
      averageGrade: overallAverage
    },
    attendance: { totals: attendanceTotals, byClass: attendance.rows },
    grades: grades.rows,
    classes: classes.rows,
    activities: activities.rows
  };
}

export async function getTeacherPerformanceReport(pool, actorInput, options = {}) {
  const actor = actorOf(actorInput);
  if (actor.role !== "admin") throw Object.assign(new Error("گزارش عملکرد معلمان فقط برای مدیر قابل مشاهده است."), { status: 403 });
  const { from, to } = rangeOf(String(options.period || "monthly"), options.from, options.to, options.date);
  const result = await pool.query(
    `WITH class_stats AS (
       SELECT t.id AS teacher_id,COUNT(DISTINCT c.id)::int AS classes_count,COUNT(DISTINCT s.id)::int AS students_count
         FROM teachers t LEFT JOIN classes c ON c.teacher_id=t.id LEFT JOIN students s ON s.class_id=c.id
        WHERE t.admin_id=$1 GROUP BY t.id
     ), attendance_stats AS (
       SELECT c.teacher_id,COUNT(a.id)::int AS attendance_records
         FROM classes c LEFT JOIN attendance a ON a.class_id=c.id AND a.date BETWEEN $2 AND $3
        JOIN teachers t ON t.id=c.teacher_id WHERE t.admin_id=$1 GROUP BY c.teacher_id
     ), grade_stats AS (
       SELECT c.teacher_id,COUNT(g.id)::int AS grades_count,ROUND(AVG(g.grade)::numeric,2) AS average_grade
         FROM classes c LEFT JOIN grades g ON g.class_id=c.id AND g.date BETWEEN $2 AND $3
        JOIN teachers t ON t.id=c.teacher_id WHERE t.admin_id=$1 GROUP BY c.teacher_id
     ), activity_stats AS (
       SELECT user_id::bigint AS teacher_id,COUNT(*)::int AS daily_activities
         FROM bale_daily_activity WHERE school_id=$1 AND role='teacher' AND created_at::date BETWEEN $2::date AND $3::date
        GROUP BY user_id
     ), assignment_stats AS (
       SELECT teacher_id,COUNT(*)::int AS assignments_created FROM assignments
        WHERE created_at::date BETWEEN $2::date AND $3::date GROUP BY teacher_id
     )
     SELECT t.id AS teacher_id,t.username AS teacher_name,
       COALESCE(cs.classes_count,0) AS classes_count,COALESCE(cs.students_count,0) AS students_count,
       COALESCE(ast.attendance_records,0) AS attendance_records,COALESCE(gs.grades_count,0) AS grades_count,
       gs.average_grade,COALESCE(ds.daily_activities,0) AS daily_activities,
       COALESCE(ass.assignments_created,0) AS assignments_created
     FROM teachers t
     LEFT JOIN class_stats cs ON cs.teacher_id=t.id
     LEFT JOIN attendance_stats ast ON ast.teacher_id=t.id
     LEFT JOIN grade_stats gs ON gs.teacher_id=t.id
     LEFT JOIN activity_stats ds ON ds.teacher_id=t.id
     LEFT JOIN assignment_stats ass ON ass.teacher_id=t.id
     WHERE t.admin_id=$1 ORDER BY daily_activities DESC,attendance_records DESC,t.username`,
    [actor.schoolId, from, to]
  );
  return { from, to, teachers: result.rows };
}

export async function getDailyWorkspace(pool, actorInput, options = {}) {
  const actor = actorOf(actorInput);
  const date = dateOf(options.date, todayInTehran());
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const [schedule, calendar, tasks, attendance, dueAssignments] = await Promise.all([
    getClassSchedule(pool, actor, { weekday }),
    getCalendarEvents(pool, actor, { from: date, to: date }),
    pool.query(`SELECT * FROM bale_daily_tasks WHERE school_id=$1 AND user_id=$2 AND role=$3 AND due_date=$4 AND status<>'cancelled' ORDER BY status,created_at`, [actor.schoolId, actor.userId, actor.role, date]),
    actor.role === "teacher"
      ? pool.query(`SELECT c.id,c.name,
          (SELECT COUNT(*)::int FROM students s WHERE s.class_id=c.id) AS students_count,
          (SELECT COUNT(*)::int FROM attendance a WHERE a.class_id=c.id AND a.date=$2) AS attendance_count
         FROM classes c WHERE c.teacher_id=$1 ORDER BY c.name`, [actor.userId, date])
      : pool.query(`SELECT c.id,c.name,t.username AS teacher_name,
          (SELECT COUNT(*)::int FROM students s WHERE s.class_id=c.id) AS students_count,
          (SELECT COUNT(*)::int FROM attendance a WHERE a.class_id=c.id AND a.date=$2) AS attendance_count
         FROM classes c JOIN teachers t ON t.id=c.teacher_id WHERE t.admin_id=$1 ORDER BY c.name`, [actor.schoolId, date]),
    actor.role === "teacher"
      ? pool.query(`SELECT COUNT(*)::int AS total FROM assignments WHERE teacher_id=$1 AND due_date=$2`, [actor.userId, date])
      : pool.query(`SELECT COUNT(*)::int AS total FROM assignments a JOIN teachers t ON t.id=a.teacher_id WHERE t.admin_id=$1 AND a.due_date=$2`, [actor.schoolId, date])
  ]);
  return {
    date, role: actor.role,
    schedule,
    calendar,
    tasks: tasks.rows,
    attendance: attendance.rows.map(row => ({ ...row, attendance_pending: Number(row.attendance_count) < Number(row.students_count) })),
    assignmentsDue: Number(dueAssignments.rows[0]?.total || 0)
  };
}


export async function broadcastSchoolNotification(pool, actorInput, data) {
  const actor = actorOf(actorInput);
  if (actor.role !== "admin") throw Object.assign(new Error("ارسال اعلان همگانی فقط برای مدیر مجاز است."), { status: 403 });
  const title = textOf(data?.title, 180);
  const message = textOf(data?.message, 3000);
  if (!title || !message) throw Object.assign(new Error("عنوان و متن اعلان الزامی است."), { status: 400 });
  const scheduledAt = data?.scheduledAt || null;
  if (scheduledAt && Number.isNaN(new Date(scheduledAt).getTime())) {
    throw Object.assign(new Error("زمان‌بندی اعلان معتبر نیست."), { status: 400 });
  }
  const result = await pool.query(
    `INSERT INTO bale_notifications(school_id,user_id,role,title,message,notification_type,scheduled_at)
     SELECT $1,t.id::text,'teacher',$2,$3,$4,$5 FROM teachers t WHERE t.admin_id=$1
     RETURNING id,user_id,role,status`,
    [actor.schoolId, title, message, textOf(data?.type || "school_announcement", 80), scheduledAt]
  );
  let adminNotification = null;
  if (data?.includeAdmin === true) {
    const adminResult = await pool.query(
      `INSERT INTO bale_notifications(school_id,user_id,role,title,message,notification_type,scheduled_at)
       VALUES($1,$2,'admin',$3,$4,$5,$6) RETURNING id`,
      [actor.schoolId, actor.userId, title, message, textOf(data?.type || "school_announcement", 80), scheduledAt]
    );
    adminNotification = adminResult.rows[0] || null;
  }
  return { recipients: result.rowCount || 0, adminNotification };
}

export async function getTeamTasks(pool, actorInput, options = {}) {
  const actor = actorOf(actorInput);
  if (actor.role !== "admin") throw Object.assign(new Error("مدیریت وظایف معلمان فقط برای مدیر مجاز است."), { status: 403 });
  const values = [actor.schoolId];
  let where = "t.admin_id=$1";
  if (options.userId) { values.push(String(options.userId)); where += ` AND d.user_id=$${values.length}`; }
  if (options.date) { values.push(dateOf(options.date)); where += ` AND d.due_date=$${values.length}`; }
  if (options.status && ["pending","completed","cancelled"].includes(String(options.status))) {
    values.push(String(options.status)); where += ` AND d.status=$${values.length}`;
  }
  const result = await pool.query(
    `SELECT d.*,t.username AS teacher_name FROM bale_daily_tasks d
       JOIN teachers t ON t.id::text=d.user_id AND t.admin_id=d.school_id
      WHERE ${where} AND d.role='teacher'
      ORDER BY d.due_date DESC,d.created_at DESC LIMIT 300`, values
  );
  return result.rows;
}

export async function getSmartDailySummary(pool, actorInput, options = {}) {
  const actor = actorOf(actorInput);
  const date = dateOf(options.date, todayInTehran());
  const workspace = await getDailyWorkspace(pool, actor, { date });
  const report = await getSchoolReport(pool, actor, { period: "daily", from: date, to: date });
  const insights = [];
  const pendingAttendance = workspace.attendance.filter(item => item.attendance_pending);
  if (pendingAttendance.length) {
    insights.push({ type: "warning", title: "حضور و غیاب ناقص", message: `${pendingAttendance.length} کلاس هنوز حضور و غیاب کامل ندارد.` });
  } else {
    insights.push({ type: "success", title: "وضعیت حضور و غیاب", message: "برای کلاس‌ها حضور و غیاب کامل ثبت شده است." });
  }
  if (Number(report.overview.assignmentsCreated) === 0) {
    insights.push({ type: "info", title: "فعالیت آموزشی", message: "در بازه انتخاب‌شده تکلیف جدیدی ثبت نشده است." });
  }
  if (report.overview.averageGrade !== null && report.overview.averageGrade < 12) {
    insights.push({ type: "warning", title: "نیازمند بررسی آموزشی", message: `میانگین نمرات ثبت‌شده ${report.overview.averageGrade} است؛ بهتر است کلاس‌های مربوط بررسی شوند.` });
  }
  if (workspace.tasks.some(task => task.status === "pending")) {
    insights.push({ type: "info", title: "وظایف در انتظار", message: `${workspace.tasks.filter(task => task.status === "pending").length} وظیفه برای امروز باقی مانده است.` });
  }
  if (!insights.length) insights.push({ type: "success", title: "وضعیت روز", message: "مورد مهمی برای پیگیری خودکار شناسایی نشد." });
  return { date, role: actor.role, overview: report.overview, insights, workspace };
}

export function createDailyAssistantExtendedRouter({ pool, authMiddleware, resolveActor }) {
  const router = express.Router();
  router.use(authMiddleware);
  router.use((req, res, next) => {
    try { req.dailyActor = actorOf(resolveActor(req)); next(); }
    catch (error) { res.status(error.status || 401).json({ success: false, message: error.message }); }
  });

  router.get("/workspace", asyncHandler(async (req, res) => res.json({ success: true, data: await getDailyWorkspace(pool, req.dailyActor, req.query) })));
  router.get("/schedule", asyncHandler(async (req, res) => res.json({ success: true, data: await getClassSchedule(pool, req.dailyActor, req.query) })));
  router.post("/schedule", asyncHandler(async (req, res) => res.status(201).json({ success: true, data: await saveClassSchedule(pool, req.dailyActor, req.body) })));
  router.put("/schedule/:id", asyncHandler(async (req, res) => res.json({ success: true, data: await saveClassSchedule(pool, req.dailyActor, req.body, req.params.id) })));
  router.delete("/schedule/:id", asyncHandler(async (req, res) => res.json({ success: true, data: await deleteClassSchedule(pool, req.dailyActor, req.params.id) })));

  router.get("/calendar", asyncHandler(async (req, res) => res.json({ success: true, data: await getCalendarEvents(pool, req.dailyActor, req.query) })));
  router.post("/calendar", asyncHandler(async (req, res) => res.status(201).json({ success: true, data: await saveCalendarEvent(pool, req.dailyActor, req.body) })));
  router.put("/calendar/:id", asyncHandler(async (req, res) => res.json({ success: true, data: await saveCalendarEvent(pool, req.dailyActor, req.body, req.params.id) })));
  router.delete("/calendar/:id", asyncHandler(async (req, res) => res.json({ success: true, data: await deleteCalendarEvent(pool, req.dailyActor, req.params.id) })));

  router.get("/attendance-reminders", asyncHandler(async (req, res) => res.json({ success: true, data: await getAttendanceReminderSettings(pool, req.dailyActor) })));
  router.put("/attendance-reminders", asyncHandler(async (req, res) => res.json({ success: true, data: await updateAttendanceReminderSettings(pool, req.dailyActor, req.body) })));

  router.get("/reports", asyncHandler(async (req, res) => res.json({ success: true, data: await getSchoolReport(pool, req.dailyActor, req.query) })));
  router.get("/teacher-performance", asyncHandler(async (req, res) => res.json({ success: true, data: await getTeacherPerformanceReport(pool, req.dailyActor, req.query) })));
  router.get("/smart-summary", asyncHandler(async (req, res) => res.json({ success: true, data: await getSmartDailySummary(pool, req.dailyActor, req.query) })));
  router.get("/team-tasks", asyncHandler(async (req, res) => res.json({ success: true, data: await getTeamTasks(pool, req.dailyActor, req.query) })));
  router.post("/notifications", asyncHandler(async (req, res) => {
    const result = await createNotification(pool, req.dailyActor, {
      title: req.body?.title, message: req.body?.message, type: req.body?.type,
      scheduledAt: req.body?.scheduledAt, userId: req.body?.userId, role: req.body?.role
    });
    res.status(201).json({ success: true, data: result });
  }));
  router.post("/notifications/broadcast", asyncHandler(async (req, res) => {
    const result = await broadcastSchoolNotification(pool, req.dailyActor, req.body || {});
    res.status(201).json({ success: true, data: result });
  }));

  router.use((error, req, res, next) => {
    console.error("[Daily Assistant Extended API]", error);
    if (res.headersSent) return next(error);
    res.status(error.status || 500).json({ success: false, message: error.message || "خطای داخلی سرور رخ داد." });
  });
  return router;
}
