// server.js — بک‌اند سامانه هوشمند مدیریت مدرسه
import express from "express";
import cors from "cors";
import pg from "pg";
import "dotenv/config";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import {
  createBaleRouter,
  sendBaleNotification,
  resolveBaleChatId
} from "./bale-integration.js";
import {
  createDailyAssistantTables
} from "./daily-assistant.js";

import {
  createDailyAssistantRouter
} from "./daily-assistant-routes.js";

import {
  startDailyScheduler
} from "./daily-scheduler.js";
import {
  createDailyAssistantExtendedTables,
  createDailyAssistantExtendedRouter,
  queueMissingAttendanceReminders,
  queueCalendarEventReminders
} from "./daily-assistant-extended.js";

const { Pool } = pg;
const app = express();
const PORT = process.env.PORT || 3000;
const SUPABASE_DB_URL = process.env.SUPABASE_DB_URL;
const JWT_SECRET = process.env.JWT_SECRET;
const OWNER_SECRET = process.env.OWNER_SECRET;

// برای رمزهای قابل مشاهده، از کلید مستقل PASSWORD_ENCRYPTION_KEY استفاده کنید.
// اگر تنظیم نشده باشد، کلید از JWT_SECRET مشتق می‌شود تا قابلیت‌ها از کار نیفتند.
const PASSWORD_KEY = crypto.createHash("sha256")
  .update(process.env.PASSWORD_ENCRYPTION_KEY || JWT_SECRET || "change-this-secret")
  .digest();

if (!SUPABASE_DB_URL || !JWT_SECRET || !OWNER_SECRET) {
  console.error("❌ متغیرهای محیطی تنظیم نشده‌اند");
  process.exit(1);
}

const pool = new Pool({
  connectionString: SUPABASE_DB_URL,
  ssl: { rejectUnauthorized: false }
});

pool.connect()
  .then(client => { client.release(); console.log("✅ Connected to Supabase (PostgreSQL)"); })
  .catch(err => console.error("❌ Supabase Connection Error:", err));

function encryptPassword(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", PASSWORD_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}.${tag.toString("hex")}.${encrypted.toString("hex")}`;
}

function decryptPassword(value) {
  if (!value) return null;
  try {
    const [ivHex, tagHex, dataHex] = String(value).split(".");
    if (!ivHex || !tagHex || !dataHex) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", PASSWORD_KEY, Buffer.from(ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    return Buffer.concat([
      decipher.update(Buffer.from(dataHex, "hex")),
      decipher.final()
    ]).toString("utf8");
  } catch {
    return null;
  }
}

const initDB = async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS admins (
      id SERIAL PRIMARY KEY, username VARCHAR(255) UNIQUE NOT NULL,
      password VARCHAR(255) NOT NULL, school_name VARCHAR(255) NOT NULL,
      subscription_code VARCHAR(255) UNIQUE, subscription_active BOOLEAN DEFAULT true,
      subscription_expires_at TIMESTAMP, created_at TIMESTAMP DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS teachers (
      id SERIAL PRIMARY KEY, admin_id INT REFERENCES admins(id) ON DELETE CASCADE,
      username VARCHAR(255) NOT NULL, password VARCHAR(255) NOT NULL,
      school_name VARCHAR(255), created_at TIMESTAMP DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS classes (
      id SERIAL PRIMARY KEY, teacher_id INT REFERENCES teachers(id) ON DELETE CASCADE,
      name VARCHAR(255) NOT NULL, subject VARCHAR(255), created_at TIMESTAMP DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS students (
      id SERIAL PRIMARY KEY, class_id INT REFERENCES classes(id) ON DELETE CASCADE,
      name VARCHAR(255) NOT NULL, password VARCHAR(255) NOT NULL, created_at TIMESTAMP DEFAULT NOW()
    )`);
    // دفتر پایه‌ها و حساب‌های یکتای دانش‌آموز در سطح مدرسه
    await pool.query(`CREATE TABLE IF NOT EXISTS student_groups (
      id SERIAL PRIMARY KEY,
      admin_id INT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
      name VARCHAR(255) NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(admin_id, name)
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS student_accounts (
      id BIGSERIAL PRIMARY KEY,
      admin_id INT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
      group_id INT NOT NULL REFERENCES student_groups(id) ON DELETE RESTRICT,
      student_code VARCHAR(32) NOT NULL UNIQUE,
      name VARCHAR(255) NOT NULL,
      password VARCHAR(255) NOT NULL,
      password_encrypted TEXT,
      must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
      password_last_changed TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW()
    )`);
    await pool.query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS account_id BIGINT REFERENCES student_accounts(id) ON DELETE SET NULL`);
    await pool.query(`ALTER TABLE classes ADD COLUMN IF NOT EXISTS student_group_id INT REFERENCES student_groups(id) ON DELETE SET NULL`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_students_class_account_unique
      ON students(class_id, account_id) WHERE account_id IS NOT NULL`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_student_accounts_admin_group ON student_accounts(admin_id, group_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_students_account_id ON students(account_id)`);
    // دو گروه نمونه برای هر مدرسه؛ مدیر می‌تواند نام آن‌ها را ویرایش کند.
    await pool.query(`INSERT INTO student_groups(admin_id, name)
      SELECT a.id, seed.name FROM admins a
      CROSS JOIN (VALUES ('نهم'), ('هشتم')) AS seed(name)
      WHERE NOT EXISTS (SELECT 1 FROM student_groups g WHERE g.admin_id=a.id)`);

    await pool.query(`CREATE TABLE IF NOT EXISTS grades (
      id SERIAL PRIMARY KEY, class_id INT REFERENCES classes(id) ON DELETE CASCADE,
      student_id INT REFERENCES students(id) ON DELETE CASCADE, student_name VARCHAR(255),
      grade NUMERIC(4,2) NOT NULL, date VARCHAR(20), created_at TIMESTAMP DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS attendance (
      id SERIAL PRIMARY KEY, class_id INT REFERENCES classes(id) ON DELETE CASCADE,
      student_id INT REFERENCES students(id) ON DELETE CASCADE, date VARCHAR(20) NOT NULL,
      status VARCHAR(20) NOT NULL, created_at TIMESTAMP DEFAULT NOW(), UNIQUE(student_id, date)
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS assignments (
      id SERIAL PRIMARY KEY, teacher_id INT REFERENCES teachers(id) ON DELETE CASCADE,
      class_name VARCHAR(255), title VARCHAR(255) NOT NULL, description TEXT,
      due_date VARCHAR(20), created_at TIMESTAMP DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS events (
      id SERIAL PRIMARY KEY, teacher_id INT REFERENCES teachers(id) ON DELETE CASCADE,
      class_name VARCHAR(255), title VARCHAR(255) NOT NULL, description TEXT,
      date VARCHAR(20), created_at TIMESTAMP DEFAULT NOW()
    )`);

    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS admin_id INT REFERENCES admins(id) ON DELETE CASCADE`);
    // Migration سازگاری: ماژول بله وضعیت فعال‌بودن معلم را بررسی می‌کند.
    // DEFAULT TRUE باعث می‌شود حساب‌های قبلی بدون تغییر وضعیت، فعال باقی بمانند.
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE`);
    await pool.query(`UPDATE teachers SET is_active = TRUE WHERE is_active IS NULL`);
    await pool.query(`ALTER TABLE teachers ALTER COLUMN is_active SET DEFAULT TRUE`);
    await pool.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE`);
    // ستون‌های لازم برای بازیابی امن رمز مدیر از ربات بله
    await pool.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS password_encrypted TEXT`);
    await pool.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS password_setup_completed BOOLEAN NOT NULL DEFAULT TRUE`);
    await pool.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS password_last_changed TIMESTAMP`);
    await pool.query(`UPDATE admins SET password_setup_completed = TRUE WHERE password_setup_completed IS NULL`);
    await pool.query(`ALTER TABLE admins ALTER COLUMN password_setup_completed SET DEFAULT TRUE`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE`);
    await pool.query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE`);
    await pool.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS password_last_changed TIMESTAMP`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS password_last_changed TIMESTAMP`);
    await pool.query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS password_last_changed TIMESTAMP`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS password_plain VARCHAR(255)`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS password_encrypted TEXT`);
    await pool.query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS password_encrypted TEXT`);

    // توکن یک‌بارمصرف تعیین رمز مدیر که از طریق /start ربات صادر می‌شود
    await pool.query(`CREATE TABLE IF NOT EXISTS bale_admin_password_setup_tokens (
      token_hash TEXT PRIMARY KEY,
      admin_id INT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
      bale_user_id TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_bale_admin_password_setup_admin
      ON bale_admin_password_setup_tokens(admin_id, expires_at)`);

    // انتقال رمزهای متنی قدیمی معلم‌ها به نسخه رمزگذاری‌شده و پاک‌کردن متن ساده
    const oldTeachers = await pool.query(
      `SELECT id, password_plain FROM teachers
       WHERE password_plain IS NOT NULL AND password_encrypted IS NULL`
    );
    for (const row of oldTeachers.rows) {
      await pool.query(
        `UPDATE teachers SET password_encrypted = $1, password_plain = NULL WHERE id = $2`,
        [encryptPassword(row.password_plain), row.id]
      );
    }
    await pool.query(`UPDATE teachers SET password_plain = NULL WHERE password_plain IS NOT NULL`);

    try {
      await pool.query(`ALTER TABLE teachers DROP CONSTRAINT IF EXISTS teachers_username_key`);
      await pool.query(`ALTER TABLE teachers ADD CONSTRAINT teachers_admin_username_unique UNIQUE(admin_id, username)`);
    } catch (e) {
      if (!String(e.message).includes("already exists")) console.warn("⚠️ Unique constraint:", e.message);
    }

    // ساخت جدول‌های دستیار روزانه پس از آماده‌شدن جداول اصلی
    await createDailyAssistantTables(pool);
    await createDailyAssistantExtendedTables(pool);

    // جدول‌های اتصال یک‌بارمصرف حساب مدرسه به بله
    await pool.query(`
      CREATE TABLE IF NOT EXISTS bale_account_link_codes (
        code_hash TEXT PRIMARY KEY,
        school_id BIGINT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'teacher')),
        expires_at TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_bale_link_codes_owner
        ON bale_account_link_codes (school_id, user_id, role, expires_at);
      CREATE TABLE IF NOT EXISTS bale_account_links (
        id BIGSERIAL PRIMARY KEY,
        school_id BIGINT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'teacher')),
        bale_user_id TEXT NOT NULL UNIQUE,
        bale_chat_id TEXT NOT NULL,
        linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (school_id, user_id, role)
      );
    `);

    await pool.query("CREATE TABLE IF NOT EXISTS feature_suggestions (id BIGSERIAL PRIMARY KEY, school_id BIGINT NOT NULL REFERENCES admins(id) ON DELETE CASCADE, user_id TEXT NOT NULL, user_role VARCHAR(20) NOT NULL CHECK (user_role IN ('admin','teacher','student')), category VARCHAR(40) NOT NULL DEFAULT 'general', title VARCHAR(120) NOT NULL, description TEXT NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','reviewing','accepted','rejected')), admin_note VARCHAR(1000), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    await pool.query("CREATE INDEX IF NOT EXISTS idx_feature_suggestions_school_created ON feature_suggestions(school_id, created_at DESC)");
    await pool.query("CREATE INDEX IF NOT EXISTS idx_feature_suggestions_owner_created ON feature_suggestions(school_id, user_role, user_id, created_at DESC)");
    console.log("✅ Tables & Migrations ready");
  } catch (e) {
    console.error("❌ Error in initDB:", e);
    throw e;
  }
};

function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "30d" });
}
function verifyToken(token) {
  try { return jwt.verify(token, JWT_SECRET); } catch { return null; }
}
const escapeStr = (s) => String(s ?? "").trim()
  .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
  .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
  .replace(/\s+/g, " ");
const normalizeUsername = (s) => String(s ?? "").trim().toLowerCase()
  .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
  .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
const normalizeDigits = (s) => String(s ?? "")
  .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
  .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
const normalizePassword = (s) => normalizeDigits(String(s ?? "").normalize("NFC").trim()).toLowerCase();

function safeCompare(a, b) {
  const aBuf = Buffer.from(String(a));
  const bBuf = Buffer.from(String(b));
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "10mb" }));
app.use(createBaleRouter({ ownerSecret: OWNER_SECRET, pool }));

async function checkAdminSubscription(req, res, next) {
  try {
    const result = await pool.query(
      "SELECT subscription_active, subscription_expires_at FROM admins WHERE id = $1",
      [req.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ ok: false, error: "مدیر پیدا نشد" });
    const admin = result.rows[0];
    if (!admin.subscription_active ||
      (admin.subscription_expires_at && new Date(admin.subscription_expires_at) < new Date())) {
      return res.status(403).json({
        ok: false, error: "SUBSCRIPTION_EXPIRED",
        message: "اشتراک منقضی شده است.", baleLink: "https://ble.ir/madrse_man"
      });
    }
    next();
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: "خطای سرور" });
  }
}

async function checkTeacherSubscription(req, res, next) {
  try {
    const result = await pool.query(
      `SELECT a.subscription_active, a.subscription_expires_at
       FROM teachers t JOIN admins a ON t.admin_id = a.id WHERE t.id = $1`,
      [req.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ ok: false, error: "معلم پیدا نشد" });
    const admin = result.rows[0];
    if (!admin.subscription_active ||
      (admin.subscription_expires_at && new Date(admin.subscription_expires_at) < new Date())) {
      return res.status(403).json({ ok: false, error: "SUBSCRIPTION_EXPIRED" });
    }
    next();
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: "خطای سرور" });
  }
}

function authMiddleware(requiredRole) {
  return (req, res, next) => {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) return res.status(401).json({ ok: false, error: "توکن نامعتبر" });
    const payload = verifyToken(token);
    if (!payload) return res.status(401).json({ ok: false, error: "توکن منقضی شده" });
    if (requiredRole && payload.role !== requiredRole) {
      return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    }
    req.user = payload;
    next();
  };
}

// پیشنهاد قابلیت جدید توسط اعضای مدرسه
async function resolveSuggestionSchoolId(user) {
  const role = String(user?.role || "");
  const userId = String(user?.id ?? "");
  if (!/^\d+$/.test(userId) || !["admin", "teacher", "student"].includes(role)) return null;

  // توکن فقط هویت را اثبات می‌کند؛ مدرسه همیشه از رکورد فعلی پایگاه داده خوانده می‌شود.
  if (role === "admin") {
    const admin = await pool.query("SELECT id FROM admins WHERE id = $1", [userId]);
    return admin.rows[0]?.id ? String(admin.rows[0].id) : null;
  }

  if (role === "teacher") {
    const teacher = await pool.query(
      "SELECT admin_id FROM teachers WHERE id = $1 AND admin_id IS NOT NULL AND COALESCE(is_active, TRUE) = TRUE",
      [userId]
    );
    return teacher.rows[0]?.admin_id ? String(teacher.rows[0].admin_id) : null;
  }

  // حساب‌های جدید: شناسه حساب باید با شناسه هویت توکن یکی باشد.
  if (user.studentAccountId !== undefined && user.studentAccountId !== null) {
    const accountId = String(user.studentAccountId);
    if (!/^\d+$/.test(accountId) || accountId !== userId) return null;
    const account = await pool.query(
      "SELECT admin_id FROM student_accounts WHERE id = $1",
      [accountId]
    );
    return account.rows[0]?.admin_id ? String(account.rows[0].admin_id) : null;
  }

  // حساب‌های قدیمی: عضویت دانش‌آموز و کلاس دقیقاً از DB تطبیق داده می‌شود.
  const classId = String(user.classId ?? "");
  if (!/^\d+$/.test(classId)) return null;
  const legacy = await pool.query(
    `SELECT t.admin_id
       FROM students s
       JOIN classes c ON c.id = s.class_id
       JOIN teachers t ON t.id = c.teacher_id
      WHERE s.id = $1 AND s.class_id = $2
      LIMIT 1`,
    [userId, classId]
  );
  return legacy.rows[0]?.admin_id ? String(legacy.rows[0].admin_id) : null;
}

app.post("/api/feature-suggestions", authMiddleware(), async (req, res) => {
  try {
    const role = String(req.user?.role || "");
    if (!["admin", "teacher", "student"].includes(role)) return res.status(403).json({ ok: false, error: "نقش شما مجاز به ثبت پیشنهاد نیست." });
    const title = String(req.body?.title ?? "").trim();
    const description = String(req.body?.description ?? "").trim();
    const categories = ["general", "education", "reports", "assistant", "security", "interface", "other"];
    const category = categories.includes(String(req.body?.category || "")) ? String(req.body.category) : "general";
    if (title.length < 4 || title.length > 120) return res.status(400).json({ ok: false, error: "عنوان باید بین ۴ تا ۱۲۰ نویسه باشد." });
    if (description.length < 10 || description.length > 3000) return res.status(400).json({ ok: false, error: "توضیحات باید بین ۱۰ تا ۳۰۰۰ نویسه باشد." });
    const schoolId = await resolveSuggestionSchoolId(req.user);
    if (!schoolId) return res.status(403).json({ ok: false, error: "مدرسه مرتبط با حساب شما مشخص نیست." });
    const result = await pool.query("INSERT INTO feature_suggestions (school_id,user_id,user_role,category,title,description) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,category,title,description,status,admin_note,created_at,updated_at", [schoolId, String(req.user.id), role, category, title, description]);
    const createdSuggestion = result.rows[0];
    // اعلان مالک در ربات بله مستقل از پاسخ API اجرا می‌شود؛ نبود تنظیمات ربات ثبت پیشنهاد را ناموفق نمی‌کند.
    const ownerBaleId = process.env.BALE_OWNER_ID;
    if (ownerBaleId) {
      const roleLabel = ({ admin: "مدیر", teacher: "معلم", student: "دانش‌آموز" })[role] || role;
      const ownerMessage = "🆕 پیشنهاد قابلیت جدید ثبت شد\\n\\nشناسه: #" + createdSuggestion.id +
        "\\nشناسه مدرسه: " + schoolId + "\\nثبت‌کننده: " + roleLabel +
        "\\nعنوان: " + title.slice(0, 120) +
        "\\nدسته: " + category +
        "\\n\\nبرای مشاهده و رسیدگی: /suggestion_" + createdSuggestion.id +
        "\\nفهرست پیشنهادها: /suggestions";
      sendBaleNotification(ownerBaleId, ownerMessage).catch(error =>
        console.error("Owner suggestion notification error:", error?.message || error)
      );
    }
    return res.status(201).json({ ok: true, suggestion: createdSuggestion });
  } catch (error) {
    console.error("Create feature suggestion error:", error);
    return res.status(500).json({ ok: false, error: "ثبت پیشنهاد انجام نشد." });
  }
});

app.get("/api/feature-suggestions", authMiddleware(), async (req, res) => {
  try {
    const role = String(req.user?.role || "");
    if (!["admin", "teacher", "student"].includes(role)) return res.status(403).json({ ok: false, error: "دسترسی ندارید." });
    const schoolId = await resolveSuggestionSchoolId(req.user);
    if (!schoolId) return res.status(403).json({ ok: false, error: "مدرسه مرتبط با حساب شما مشخص نیست." });
    const result = role === "admin"
      ? await pool.query("SELECT id,user_id,user_role,category,title,description,status,admin_note,created_at,updated_at FROM feature_suggestions WHERE school_id=$1 ORDER BY created_at DESC LIMIT 200", [schoolId])
      : await pool.query("SELECT id,user_role,category,title,description,status,admin_note,created_at,updated_at FROM feature_suggestions WHERE school_id=$1 AND user_id=$2 AND user_role=$3 ORDER BY created_at DESC LIMIT 100", [schoolId, String(req.user.id), role]);
    return res.json({ ok: true, suggestions: result.rows });
  } catch (error) {
    console.error("List feature suggestions error:", error);
    return res.status(500).json({ ok: false, error: "دریافت پیشنهادها انجام نشد." });
  }
});

app.put("/api/admin/feature-suggestions/:id", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!/^\d+$/.test(id)) return res.status(400).json({ ok: false, error: "شناسه پیشنهاد نامعتبر است." });
    const status = String(req.body?.status || "");
    if (!["pending", "reviewing", "accepted", "rejected"].includes(status)) return res.status(400).json({ ok: false, error: "وضعیت انتخاب‌شده معتبر نیست." });
    const note = String(req.body?.adminNote ?? "").trim();
    if (note.length > 1000) return res.status(400).json({ ok: false, error: "پاسخ مدیر حداکثر ۱۰۰۰ نویسه است." });
    const result = await pool.query("UPDATE feature_suggestions SET status=$1,admin_note=$2,updated_at=NOW() WHERE id=$3 AND school_id=$4 RETURNING id,user_role,category,title,description,status,admin_note,created_at,updated_at", [status, note || null, id, String(req.user.id)]);
    if (!result.rows.length) return res.status(404).json({ ok: false, error: "پیشنهاد در مدرسه شما پیدا نشد." });
    return res.json({ ok: true, suggestion: result.rows[0] });
  } catch (error) {
    console.error("Update feature suggestion error:", error);
    return res.status(500).json({ ok: false, error: "به‌روزرسانی پیشنهاد انجام نشد." });
  }
});

// پنل مالک: مشاهده و رسیدگی سراسری به پیشنهادهای همه مدارس
app.post("/api/owner/feature-suggestions", async (req, res) => {
  if (!safeCompare(escapeStr(req.body?.ownerSecret), OWNER_SECRET)) {
    return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
  }
  try {
    const status = String(req.body?.status || "");
    const schoolId = String(req.body?.schoolId || "");
    const allowedStatuses = ["pending", "reviewing", "accepted", "rejected"];
    if (status && !allowedStatuses.includes(status)) {
      return res.status(400).json({ ok: false, error: "فیلتر وضعیت معتبر نیست." });
    }
    if (schoolId && !/^\\d+$/.test(schoolId)) {
      return res.status(400).json({ ok: false, error: "شناسه مدرسه معتبر نیست." });
    }
    const result = await pool.query(
      `SELECT fs.id, fs.school_id, a.school_name, fs.user_id, fs.user_role,
              fs.category, fs.title, fs.description, fs.status, fs.admin_note,
              fs.created_at, fs.updated_at
         FROM feature_suggestions fs
         JOIN admins a ON a.id = fs.school_id
        WHERE ($1 = '' OR fs.status = $1)
          AND ($2 = '' OR fs.school_id::text = $2)
        ORDER BY fs.created_at DESC
        LIMIT 500`,
      [status, schoolId]
    );
    return res.json({ ok: true, suggestions: result.rows });
  } catch (error) {
    console.error("Owner feature suggestions list error:", error);
    return res.status(500).json({ ok: false, error: "دریافت پیشنهادها انجام نشد." });
  }
});

app.put("/api/owner/feature-suggestions/:id", async (req, res) => {
  if (!safeCompare(escapeStr(req.body?.ownerSecret), OWNER_SECRET)) {
    return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
  }
  try {
    const id = String(req.params.id || "");
    if (!/^\\d+$/.test(id)) {
      return res.status(400).json({ ok: false, error: "شناسه پیشنهاد نامعتبر است." });
    }
    const status = String(req.body?.status || "");
    if (!["pending", "reviewing", "accepted", "rejected"].includes(status)) {
      return res.status(400).json({ ok: false, error: "وضعیت انتخاب‌شده معتبر نیست." });
    }
    const note = String(req.body?.adminNote ?? "").trim();
    if (note.length > 1000) {
      return res.status(400).json({ ok: false, error: "پاسخ حداکثر ۱۰۰۰ نویسه است." });
    }
    const result = await pool.query(
      `UPDATE feature_suggestions
          SET status = $1, admin_note = $2, updated_at = NOW()
        WHERE id = $3
        RETURNING id, school_id, user_role, category, title, description,
                  status, admin_note, created_at, updated_at`,
      [status, note || null, id]
    );
    if (!result.rows.length) {
      return res.status(404).json({ ok: false, error: "پیشنهاد پیدا نشد." });
    }
    return res.json({ ok: true, suggestion: result.rows[0] });
  } catch (error) {
    console.error("Owner feature suggestion update error:", error);
    return res.status(500).json({ ok: false, error: "به‌روزرسانی پیشنهاد انجام نشد." });
  }
});

// احراز هویت دستیار روزانه: فقط مدیر و معلم با اشتراک معتبر
function dailyAssistantAuth(req, res, next) {
  return authMiddleware()(req, res, async () => {
    try {
      // schoolId همیشه از پایگاه داده/شناسه مدیر جاری تعیین می‌شود تا توکن قدیمی
      // نتواند پس از جابه‌جایی حساب معلم، دسترسی مدرسه قبلی را حفظ کند.
      if (req.user?.role === "admin") {
        req.user.schoolId = String(req.user.id);
      } else if (req.user?.role === "teacher") {
        const teacher = await pool.query(
          "SELECT admin_id, COALESCE(is_active, TRUE) AS is_active FROM teachers WHERE id=$1",
          [req.user.id]
        );
        if (!teacher.rows.length || !teacher.rows[0].admin_id) {
          return res.status(401).json({ success: false, message: "حساب معلم معتبر نیست یا به مدرسه‌ای متصل نیست." });
        }
        if (!teacher.rows[0].is_active) {
          return res.status(403).json({ success: false, message: "حساب معلم توسط مدیر مدرسه غیرفعال شده است." });
        }
        req.user.schoolId = String(teacher.rows[0].admin_id);
      }
    } catch (error) {
      console.error("Daily assistant school lookup error:", error);
      return res.status(500).json({ success: false, message: "بررسی مدرسه کاربر انجام نشد." });
    }

    if (req.user?.role === "admin") {
      return checkAdminSubscription(req, res, next);
    }

    if (req.user?.role === "teacher") {
      return checkTeacherSubscription(req, res, next);
    }

    return res.status(403).json({
      success: false,
      message: "دسترسی به دستیار روزانه فقط برای مدیر و معلم مجاز است."
    });
  });
}

// دریافت کد یک‌بارمصرف برای اتصال حساب به ربات بله
app.post("/api/daily-assistant/bale-link-code", dailyAssistantAuth, async (req, res) => {
  try {
    const userId = String(req.user.id);
    const role = String(req.user.role);
    let schoolId = req.user.schoolId ? String(req.user.schoolId) : "";

    // سازگاری با توکن‌های قدیمی که هنوز schoolId داخل آن‌ها نیست.
    if (!schoolId && role === "admin") schoolId = userId;
    if (!schoolId && role === "teacher") {
      const teacherSchool = await pool.query(
        "SELECT admin_id FROM teachers WHERE id = $1",
        [userId]
      );
      schoolId = teacherSchool.rows[0]?.admin_id ? String(teacherSchool.rows[0].admin_id) : "";
    }

    if (!schoolId || !["admin", "teacher"].includes(role)) {
      return res.status(400).json({ success: false, message: "اطلاعات حساب برای اتصال کامل نیست." });
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = crypto.createHash("sha256").update(code).digest("hex");

    await pool.query(
      `UPDATE bale_account_link_codes
          SET consumed_at = NOW()
        WHERE school_id = $1 AND user_id = $2 AND role = $3
          AND consumed_at IS NULL`,
      [schoolId, userId, role]
    );

    await pool.query(
      `INSERT INTO bale_account_link_codes
        (code_hash, school_id, user_id, role, expires_at)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '10 minutes')`,
      [codeHash, schoolId, userId, role]
    );

    res.json({
      success: true,
      code,
      expiresInSeconds: 600,
      message: "این کد را تا ۱۰ دقیقه آینده در گفت‌وگوی خصوصی ربات بله ارسال کنید."
    });
  } catch (error) {
    console.error("Bale link code error:", error);
    res.status(500).json({ success: false, message: "ساخت کد اتصال انجام نشد." });
  }
});

// مسیر مستقل اتصال بله برای پنل مدیر و معلم؛ امکانات دستیار ربات بدون تغییر باقی می‌ماند.
app.post("/api/bale/link-code", dailyAssistantAuth, async (req, res) => {
  try {
    const userId = String(req.user.id);
    const role = String(req.user.role);
    const requestedRole = String(req.body?.role || role);
    if (!["admin", "teacher"].includes(role) || requestedRole !== role) {
      return res.status(403).json({ success: false, message: "نقش حساب برای این اتصال معتبر نیست." });
    }
    let schoolId = req.user.schoolId ? String(req.user.schoolId) : "";
    if (!schoolId && role === "admin") schoolId = userId;
    if (!schoolId && role === "teacher") {
      const teacherSchool = await pool.query("SELECT admin_id FROM teachers WHERE id=$1", [userId]);
      schoolId = teacherSchool.rows[0]?.admin_id ? String(teacherSchool.rows[0].admin_id) : "";
    }
    if (!schoolId) return res.status(400).json({ success: false, message: "اطلاعات مدرسه حساب کامل نیست." });
    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = crypto.createHash("sha256").update(code).digest("hex");
    await pool.query(`UPDATE bale_account_link_codes SET consumed_at=NOW() WHERE school_id=$1 AND user_id=$2 AND role=$3 AND consumed_at IS NULL`, [schoolId, userId, role]);
    await pool.query(`INSERT INTO bale_account_link_codes (code_hash,school_id,user_id,role,expires_at) VALUES ($1,$2,$3,$4,NOW()+INTERVAL '10 minutes')`, [codeHash, schoolId, userId, role]);
    return res.json({ success: true, code, expiresInSeconds: 600, message: "کد را تا ۱۰ دقیقه آینده در گفت‌وگوی خصوصی ربات بله ارسال کنید." });
  } catch (error) {
    console.error("Standalone Bale link code error:", error);
    return res.status(500).json({ success: false, message: "ساخت کد اتصال انجام نشد." });
  }
});

// وضعیت اتصال حساب جاری به ربات بله
app.get("/api/bale/link-status", dailyAssistantAuth, async (req, res) => {
  try {
    const userId = String(req.user.id);
    const role = String(req.user.role);
    if (!["admin", "teacher"].includes(role)) {
      return res.status(403).json({ success: false, message: "نقش حساب برای اتصال بله معتبر نیست." });
    }

    let schoolId = req.user.schoolId ? String(req.user.schoolId) : "";
    if (!schoolId && role === "admin") schoolId = userId;
    if (!schoolId && role === "teacher") {
      const teacherSchool = await pool.query("SELECT admin_id FROM teachers WHERE id=$1", [userId]);
      schoolId = teacherSchool.rows[0]?.admin_id ? String(teacherSchool.rows[0].admin_id) : "";
    }
    if (!schoolId) return res.status(400).json({ success: false, message: "اطلاعات مدرسه حساب کامل نیست." });

    const result = await pool.query(
      `SELECT linked_at FROM bale_account_links
        WHERE school_id=$1 AND user_id=$2 AND role=$3
        LIMIT 1`,
      [schoolId, userId, role]
    );
    return res.json({
      success: true,
      linked: result.rows.length > 0,
      linkedAt: result.rows[0]?.linked_at || null
    });
  } catch (error) {
    console.error("Bale link status error:", error);
    return res.status(500).json({ success: false, message: "دریافت وضعیت اتصال انجام نشد." });
  }
});

// قطع اتصال فقط برای حساب احراز هویت‌شده؛ سوابق، تنظیمات و اعلان‌های ارسال‌شده حفظ می‌شوند.
app.delete("/api/bale/link", dailyAssistantAuth, async (req, res) => {
  let client = null;
  try {
    client = await pool.connect();
    const userId = String(req.user.id);
    const role = String(req.user.role);
    if (!["admin", "teacher"].includes(role)) {
      return res.status(403).json({ success: false, message: "نقش حساب برای قطع اتصال معتبر نیست." });
    }

    let schoolId = req.user.schoolId ? String(req.user.schoolId) : "";
    if (!schoolId && role === "admin") schoolId = userId;
    if (!schoolId && role === "teacher") {
      const teacherSchool = await client.query("SELECT admin_id FROM teachers WHERE id=$1", [userId]);
      schoolId = teacherSchool.rows[0]?.admin_id ? String(teacherSchool.rows[0].admin_id) : "";
    }
    if (!schoolId) return res.status(400).json({ success: false, message: "اطلاعات مدرسه حساب کامل نیست." });

    await client.query("BEGIN");
    const linked = await client.query(
      `SELECT bale_user_id FROM bale_account_links
        WHERE school_id=$1 AND user_id=$2 AND role=$3
        FOR UPDATE`,
      [schoolId, userId, role]
    );
    if (!linked.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "این حساب به ربات بله متصل نیست." });
    }

    const baleUserId = String(linked.rows[0].bale_user_id);
    await client.query(
      `DELETE FROM bale_account_links
        WHERE school_id=$1 AND user_id=$2 AND role=$3`,
      [schoolId, userId, role]
    );
    await client.query(
      `DELETE FROM bale_user_active_roles
        WHERE bale_user_id=$1 AND school_id=$2 AND user_id=$3 AND role=$4`,
      [baleUserId, schoolId, userId, role]
    );
    await client.query(
      `UPDATE bale_notifications SET status='cancelled', processing_at=NULL
        WHERE school_id=$1 AND user_id=$2 AND role=$3
          AND (status='pending' OR (status='failed' AND processing_at IS NOT NULL))`,
      [schoolId, userId, role]
    );
    await client.query(
      `UPDATE bale_account_link_codes SET consumed_at=NOW()
        WHERE school_id=$1 AND user_id=$2 AND role=$3 AND consumed_at IS NULL`,
      [schoolId, userId, role]
    );
    await client.query("COMMIT");
    return res.json({
      success: true,
      message: "اتصال این حساب قطع شد. سوابق و تنظیمات دستیار روزانه حفظ شده‌اند."
    });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("Bale unlink error:", error);
    return res.status(500).json({ success: false, message: "قطع اتصال حساب انجام نشد." });
  } finally {
    client?.release();
  }
});

app.use("/api/daily-assistant", createDailyAssistantRouter({
  pool,
  authMiddleware: dailyAssistantAuth,
  resolveActor: req => ({
    userId: req.user.id,
    schoolId: req.user.schoolId,
    role: req.user.role
  })
}));

app.use("/api/daily-assistant", createDailyAssistantExtendedRouter({
  pool,
  authMiddleware: dailyAssistantAuth,
  resolveActor: req => ({
    userId: req.user.id,
    schoolId: req.user.schoolId,
    role: req.user.role
  })
}));

async function verifyAndUpgradePassword(table, id, suppliedPassword, existingHash) {
  if (!["admins", "teachers", "students", "student_accounts"].includes(table)) return false;
  const raw = String(suppliedPassword ?? "").normalize("NFC").trim();
  const canonical = normalizePassword(raw);
  if (!canonical || !existingHash) return false;
  if (await bcrypt.compare(canonical, existingHash)) return true;
  // حساب‌های قدیمی: اگر رمز دقیق قبلی درست باشد، هش به قالب بدون حساسیت حروف ارتقا می‌یابد.
  if (raw !== canonical && await bcrypt.compare(raw, existingHash)) {
    const upgradedHash = await bcrypt.hash(canonical, 10);
    const encrypted = encryptPassword(canonical);
    if (table === "student_accounts") {
      await pool.query("UPDATE student_accounts SET password=$1,password_encrypted=$2 WHERE id=$3", [upgradedHash, encrypted, id]);
      await pool.query("UPDATE students SET password=$1,password_encrypted=$2 WHERE account_id=$3", [upgradedHash, encrypted, id]);
    } else {
      await pool.query(`UPDATE ${table} SET password=$1,password_encrypted=$2 WHERE id=$3`, [upgradedHash, encrypted, id]);
      if (table === "students") {
        await pool.query("UPDATE student_accounts SET password=$1,password_encrypted=$2 WHERE id=(SELECT account_id FROM students WHERE id=$3) AND EXISTS(SELECT 1 FROM students WHERE id=$3 AND account_id IS NOT NULL)", [upgradedHash, encrypted, id]);
      }
    }
    return true;
  }
  return false;
}

async function verifyAccountPassword(table, id, password) {
  if (!["admins", "teachers"].includes(table)) return false;
  const result = await pool.query(`SELECT password FROM ${table} WHERE id = $1`, [id]);
  if (!result.rows.length) return false;
  return verifyAndUpgradePassword(table, id, password, result.rows[0].password);
}

async function verifyTeacherOwnsClass(teacherId, classId) {
  const result = await pool.query(
    "SELECT id FROM classes WHERE id = $1 AND teacher_id = $2",
    [classId, teacherId]
  );
  return result.rows.length > 0;
}

// ================== API ها ==================
app.get("/health", (_req, res) => res.json({ ok: true, status: "Live" }));

// پنل مالک
app.post("/api/verify-owner", async (req, res) => {
  if (!safeCompare(escapeStr(req.body?.ownerSecret), OWNER_SECRET)) {
    return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
  }
  res.json({ ok: true });
});

app.post("/api/owner/admins", async (req, res) => {
  if (!safeCompare(escapeStr(req.body?.ownerSecret), OWNER_SECRET)) {
    return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
  }
  const result = await pool.query(`
    SELECT id, username, school_name, subscription_code, subscription_active,
    subscription_expires_at,
    (SELECT COUNT(*) FROM teachers WHERE admin_id = admins.id) AS teacher_count
    FROM admins ORDER BY id DESC
  `);
  res.json({ ok: true, admins: result.rows });
});

app.post("/api/owner/delete-admin", async (req, res) => {
  if (!safeCompare(escapeStr(req.body?.ownerSecret), OWNER_SECRET)) {
    return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
  }
  await pool.query("DELETE FROM admins WHERE id = $1", [parseInt(req.body?.adminId)]);
  res.json({ ok: true });
});

app.post("/api/owner/renew-admin", async (req, res) => {
  if (!safeCompare(escapeStr(req.body?.ownerSecret), OWNER_SECRET)) {
    return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
  }
  await pool.query(
    `UPDATE admins SET subscription_active = true,
     subscription_expires_at = NOW() + INTERVAL '1 year' WHERE id = $1`,
    [parseInt(req.body?.adminId)]
  );
  res.json({ ok: true });
});

app.post("/api/setup/admin", async (req, res) => {
  if (!safeCompare(escapeStr(req.body?.ownerSecret), OWNER_SECRET)) {
    return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
  }
  const username = normalizeUsername(req.body?.username);
  const password = normalizePassword(req.body?.password);
  const schoolName = escapeStr(req.body?.schoolName);
  if (!username || !password || !schoolName) {
    return res.status(400).json({ ok: false, error: "تمام فیلدها الزامی هستند" });
  }
  const exists = await pool.query("SELECT id FROM admins WHERE username = $1", [username]);
  if (exists.rows.length) return res.status(409).json({ ok: false, error: "نام کاربری تکراری" });
  const hashed = await bcrypt.hash(password, 10);
  const subCode = "MAD-" + crypto.randomBytes(3).toString("hex").toUpperCase();
  const result = await pool.query(
    `INSERT INTO admins
     (username, password, school_name, subscription_code, subscription_active,
      subscription_expires_at, password_last_changed)
     VALUES ($1, $2, $3, $4, true, NOW() + INTERVAL '1 year', NOW()) RETURNING id`,
    [username, hashed, schoolName, subCode]
  );
  res.json({
    ok: true,
    admin: { id: result.rows[0].id, username, schoolName, subscriptionCode: subCode }
  });
});

// ورود مدیر
app.post("/api/login/admin", async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const rawPassword = String(req.body?.password ?? "").normalize("NFC").trim();
  const password = normalizePassword(rawPassword);
  const result = await pool.query("SELECT * FROM admins WHERE username = $1", [username]);
  if (!result.rows.length) return res.status(401).json({ ok: false, error: "نام کاربری یا رمز اشتباه" });
  const admin = result.rows[0];
  if (!(await verifyAndUpgradePassword("admins", admin.id, rawPassword, admin.password))) {
    return res.status(401).json({ ok: false, error: "نام کاربری یا رمز اشتباه" });
  }
  if (!admin.subscription_active ||
    (admin.subscription_expires_at && new Date(admin.subscription_expires_at) < new Date())) {
    return res.status(403).json({
      ok: false, error: "SUBSCRIPTION_EXPIRED", message: "اشتراک منقضی شده",
      baleLink: "https://ble.ir/madrse_man"
    });
  }
  const token = signToken({
    id: admin.id,
    schoolId: admin.id,
    role: "admin",
    username: admin.username
  });
  res.json({
    ok: true, token,
    user: {
      id: admin.id, username: admin.username, schoolName: admin.school_name,
      role: "admin", mustChangePassword: admin.must_change_password
    }
  });
});

// ورود معلم
app.post("/api/login/teacher", async (req, res) => {
  const schoolName = escapeStr(req.body?.schoolName);
  const username = normalizeUsername(req.body?.username);
  const rawPassword = String(req.body?.password ?? "").normalize("NFC").trim();
  const password = normalizePassword(rawPassword);
  const result = await pool.query(`
    SELECT t.*, a.subscription_active, a.subscription_expires_at
    FROM teachers t JOIN admins a ON t.admin_id = a.id
    WHERE t.username = $1 AND (LOWER(COALESCE(t.school_name, '')) = LOWER($2) OR LOWER(a.school_name) = LOWER($2))
  `, [username, schoolName]);
  if (!result.rows.length) {
    return res.status(401).json({ ok: false, error: "نام مدرسه، نام کاربری یا رمز اشتباه است" });
  }
  const teacher = result.rows[0];
  if (!(await verifyAndUpgradePassword("teachers", teacher.id, rawPassword, teacher.password))) {
    return res.status(401).json({ ok: false, error: "نام مدرسه، نام کاربری یا رمز اشتباه است" });
  }
  if (!teacher.subscription_active ||
    (teacher.subscription_expires_at && new Date(teacher.subscription_expires_at) < new Date())) {
    return res.status(403).json({ ok: false, error: "SUBSCRIPTION_EXPIRED" });
  }
  const token = signToken({
    id: teacher.id,
    schoolId: teacher.admin_id,
    role: "teacher",
    username: teacher.username
  });
  res.json({
    ok: true, token,
    user: {
      id: teacher.id, username: teacher.username, schoolName: teacher.school_name,
      role: "teacher", mustChangePassword: teacher.must_change_password
    }
  });
});

// ورود دانش‌آموز: حساب‌های جدید با کد یکتای دانش‌آموزی؛ حساب‌های قدیمی همچنان با روش قبلی
app.post("/api/login/student", async (req, res) => {
  const studentCode = normalizeDigits(String(req.body?.studentCode || "").trim()).toUpperCase();
  const rawPassword = String(req.body?.password ?? "").normalize("NFC").trim();
  const password = normalizePassword(rawPassword);
  if (studentCode) {
    const result = await pool.query(`SELECT sa.*, g.name AS group_name, a.school_name
      FROM student_accounts sa
      JOIN student_groups g ON g.id=sa.group_id
      JOIN admins a ON a.id=sa.admin_id
      WHERE UPPER(sa.student_code)=UPPER($1)`, [studentCode]);
    if (!result.rows.length || !(await verifyAndUpgradePassword("student_accounts", result.rows[0]?.id, rawPassword, result.rows[0]?.password))) {
      return res.status(401).json({ ok:false, error:"کد دانش‌آموزی یا رمز عبور اشتباه است" });
    }
    const student=result.rows[0];
    const token=signToken({id:Number(student.id), studentAccountId:Number(student.id), schoolId:student.admin_id, role:"student", name:student.name});
    return res.json({ok:true,token,user:{id:Number(student.id),studentAccountId:Number(student.id),studentCode:student.student_code,name:student.name,groupName:student.group_name,schoolName:student.school_name,role:"student",mustChangePassword:student.must_change_password}});
  }
  // سازگاری ورود دانش‌آموزانی که قبل از این قابلیت حساب داشته‌اند
  const className=escapeStr(req.body?.className);
  const name=escapeStr(req.body?.name);
  const classResult=await pool.query(`SELECT c.id,c.name,t.admin_id FROM classes c JOIN teachers t ON t.id=c.teacher_id WHERE TRIM(c.name)=$1`,[className]);
  if(!classResult.rows.length)return res.status(401).json({ok:false,error:"کلاس پیدا نشد"});
  const classIds=classResult.rows.map(x=>x.id);
  const studentResult=await pool.query(`SELECT s.* FROM students s WHERE s.class_id=ANY($1::int[]) AND TRIM(s.name)=$2 ORDER BY s.id`,[classIds,name]);
  for(const student of studentResult.rows){
    if(await verifyAndUpgradePassword("students", student.id, rawPassword, student.password)){
      const token=signToken({id:student.id,role:"student",name:student.name,classId:student.class_id});
      return res.json({ok:true,token,user:{id:student.id,name:student.name,classId:student.class_id,className,role:"student",mustChangePassword:student.must_change_password}});
    }
  }
  return res.status(401).json({ok:false,error:"دانش‌آموز یا رمز عبور پیدا نشد"});
});

// تغییر رمز فقط برای دانش‌آموز؛ معلم باید از مدیر درخواست کند
app.post("/api/user/change-password", async (req, res) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  const payload = verifyToken(token);
  if (!payload) return res.status(401).json({ ok: false, error: "توکن نامعتبر" });
  if (payload.role === "teacher") {
    return res.status(403).json({ ok: false, error: "تغییر رمز معلم فقط توسط مدیر امکان‌پذیر است" });
  }
  if (payload.role !== "student") {
    return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
  }

  const oldP = String(req.body?.oldPassword ?? "").normalize("NFC").trim();
  const newP = normalizePassword(req.body?.newPassword);
  if (!oldP || !newP || newP.length < 6) {
    return res.status(400).json({ ok: false, error: "رمز جدید باید حداقل ۶ کاراکتر باشد" });
  }
  const hashed = await bcrypt.hash(newP, 10);
  const encrypted = encryptPassword(newP);
  if (payload.studentAccountId) {
    const result=await pool.query("SELECT password FROM student_accounts WHERE id=$1",[payload.studentAccountId]);
    if(!result.rows.length)return res.status(404).json({ok:false,error:"دانش‌آموز پیدا نشد"});
    if(!(await verifyAndUpgradePassword("student_accounts", payload.studentAccountId, oldP, result.rows[0].password)))return res.status(401).json({ok:false,error:"رمز فعلی اشتباه است"});
    await pool.query(`UPDATE student_accounts SET password=$1,password_encrypted=$2,must_change_password=false,password_last_changed=NOW() WHERE id=$3`,[hashed,encrypted,payload.studentAccountId]);
    await pool.query(`UPDATE students SET password=$1,password_encrypted=$2,must_change_password=false,password_last_changed=NOW() WHERE account_id=$3`,[hashed,encrypted,payload.studentAccountId]);
  } else {
    const result=await pool.query("SELECT password FROM students WHERE id=$1",[payload.id]);
    if(!result.rows.length)return res.status(404).json({ok:false,error:"دانش‌آموز پیدا نشد"});
    if(!(await verifyAndUpgradePassword("students", payload.id, oldP, result.rows[0].password)))return res.status(401).json({ok:false,error:"رمز فعلی اشتباه است"});
    await pool.query(`UPDATE students SET password=$1,password_encrypted=$2,must_change_password=false,password_last_changed=NOW() WHERE id=$3`,[hashed,encrypted,payload.id]);
  }
  res.json({ ok: true, message: "رمز با موفقیت تغییر یافت" });
});

// ================== پنل مدیر ==================
app.get("/api/admin/teachers", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const result = await pool.query(`
    SELECT t.id, t.username, t.school_name, t.must_change_password, t.created_at,
      (SELECT COUNT(*) FROM classes WHERE teacher_id = t.id) AS class_count
    FROM teachers t WHERE t.admin_id = $1 ORDER BY t.id DESC
  `, [req.user.id]);
  res.json({ ok: true, teachers: result.rows });
});

app.post("/api/admin/verify-view-password", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const adminPassword = String(req.body?.adminPassword ?? "").normalize("NFC").trim();
  const match = await verifyAccountPassword("admins", req.user.id, adminPassword);
  if (!match) return res.status(401).json({ ok: false, error: "رمز عبور مدیر اشتباه است" });
  res.json({ ok: true });
});

// دریافت رمز معلم با تأیید مجدد رمز مدیر
app.post("/api/admin/teachers/:id/password", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const adminPassword = String(req.body?.adminPassword ?? "").normalize("NFC").trim();
  if (!(await verifyAccountPassword("admins", req.user.id, adminPassword))) {
    return res.status(401).json({ ok: false, error: "رمز عبور مدیر اشتباه است" });
  }
  const result = await pool.query(
    "SELECT password_encrypted FROM teachers WHERE id = $1 AND admin_id = $2",
    [req.params.id, req.user.id]
  );
  if (!result.rows.length) return res.status(404).json({ ok: false, error: "معلم پیدا نشد" });
  const password = decryptPassword(result.rows[0].password_encrypted);
  if (!password) {
    return res.status(409).json({ ok: false, error: "رمز قبلی قابل نمایش نیست؛ برای معلم رمز جدید تعیین کنید." });
  }
  res.json({ ok: true, password });
});

// دریافت رمز دانش‌آموز توسط مدیر همان مدرسه
app.post("/api/admin/students/:id/password", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const adminPassword = String(req.body?.adminPassword ?? "").normalize("NFC").trim();
  if (!(await verifyAccountPassword("admins", req.user.id, adminPassword))) {
    return res.status(401).json({ ok: false, error: "رمز عبور مدیر اشتباه است" });
  }
  const result = await pool.query(`
    SELECT COALESCE(sa.password_encrypted, s.password_encrypted) AS password_encrypted
    FROM students s
    LEFT JOIN student_accounts sa ON sa.id=s.account_id
    LEFT JOIN classes c ON c.id=s.class_id
    LEFT JOIN teachers t ON t.id=c.teacher_id
    WHERE s.id=$1 AND (sa.admin_id=$2 OR t.admin_id=$2)
  `, [req.params.id, req.user.id]);
  if (!result.rows.length) return res.status(404).json({ ok: false, error: "دانش‌آموز پیدا نشد" });
  const password = decryptPassword(result.rows[0].password_encrypted);
  if (!password) {
    return res.status(409).json({ ok: false, error: "رمز قبلی قابل بازیابی نیست؛ رمز دانش‌آموز را بازنشانی کنید." });
  }
  res.json({ ok: true, password });
});

async function ensureDefaultStudentGroups(adminId){
  await pool.query(`INSERT INTO student_groups(admin_id,name) VALUES($1,'نهم'),($1,'هشتم') ON CONFLICT(admin_id,name) DO NOTHING`,[adminId]);
}

// ================== بانک دانش‌آموزان مدرسه ==================
app.get("/api/admin/student-groups", authMiddleware("admin"), checkAdminSubscription, async (req,res)=>{
  await ensureDefaultStudentGroups(req.user.id);
  const result=await pool.query(`SELECT g.id,g.name,g.created_at,COUNT(sa.id)::int AS student_count
    FROM student_groups g LEFT JOIN student_accounts sa ON sa.group_id=g.id
    WHERE g.admin_id=$1 GROUP BY g.id ORDER BY g.id`,[req.user.id]);
  res.json({ok:true,groups:result.rows});
});
app.post("/api/admin/student-groups", authMiddleware("admin"), checkAdminSubscription, async (req,res)=>{
  const name=escapeStr(req.body?.name);
  if(!name)return res.status(400).json({ok:false,error:"نام پایه یا کلاس را وارد کنید"});
  try{const result=await pool.query(`INSERT INTO student_groups(admin_id,name) VALUES($1,$2) RETURNING id,name`,[req.user.id,name]);res.json({ok:true,group:result.rows[0]});}
  catch(e){if(e.code==="23505")return res.status(409).json({ok:false,error:"این نام قبلاً ثبت شده است"});throw e;}
});
app.put("/api/admin/student-groups/:id", authMiddleware("admin"), checkAdminSubscription, async (req,res)=>{
  const name=escapeStr(req.body?.name);if(!name)return res.status(400).json({ok:false,error:"نام جدید را وارد کنید"});
  try{const result=await pool.query(`UPDATE student_groups SET name=$1 WHERE id=$2 AND admin_id=$3 RETURNING id,name`,[name,req.params.id,req.user.id]);if(!result.rows.length)return res.status(404).json({ok:false,error:"پایه پیدا نشد"});res.json({ok:true,group:result.rows[0]});}
  catch(e){if(e.code==="23505")return res.status(409).json({ok:false,error:"این نام قبلاً ثبت شده است"});throw e;}
});
app.get("/api/admin/student-groups/:id/students", authMiddleware("admin"), checkAdminSubscription, async (req,res)=>{
  const group=await pool.query("SELECT id,name FROM student_groups WHERE id=$1 AND admin_id=$2",[req.params.id,req.user.id]);
  if(!group.rows.length)return res.status(404).json({ok:false,error:"پایه پیدا نشد"});
  const students=await pool.query(`SELECT id,student_code,name,must_change_password,created_at FROM student_accounts WHERE group_id=$1 AND admin_id=$2 ORDER BY name,id`,[req.params.id,req.user.id]);
  res.json({ok:true,group:group.rows[0],students:students.rows});
});
app.post("/api/admin/student-groups/:id/students", authMiddleware("admin"), checkAdminSubscription, async (req,res)=>{
  const group=await pool.query("SELECT id FROM student_groups WHERE id=$1 AND admin_id=$2",[req.params.id,req.user.id]);
  if(!group.rows.length)return res.status(404).json({ok:false,error:"پایه پیدا نشد"});
  let names=Array.isArray(req.body?.names)?req.body.names:[];
  names=names.map(x=>escapeStr(x)).filter(Boolean);
  if(!names.length)return res.status(400).json({ok:false,error:"نام دانش‌آموزان را هر کدام در یک خط وارد کنید"});
  if(names.length>500)return res.status(400).json({ok:false,error:"در هر بار حداکثر ۵۰۰ دانش‌آموز وارد کنید"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const created=[];
    for(const name of names){
      let studentCode;
      for(let attempt=0;attempt<5;attempt++){
        studentCode="ST-"+crypto.randomBytes(4).toString("hex").toUpperCase();
        const exists=await client.query("SELECT 1 FROM student_accounts WHERE student_code=$1",[studentCode]);
        if(!exists.rows.length)break;
        studentCode=null;
      }
      if(!studentCode)throw new Error("ساخت کد یکتای دانش‌آموز ممکن نشد");
      const tempPassword=normalizePassword(crypto.randomBytes(4).toString("hex").toUpperCase());
      const hashed=await bcrypt.hash(tempPassword,10);
      const encrypted=encryptPassword(tempPassword);
      const result=await client.query(`INSERT INTO student_accounts(admin_id,group_id,student_code,name,password,password_encrypted,must_change_password,password_last_changed)
        VALUES($1,$2,$3,$4,$5,$6,true,NOW()) RETURNING id,student_code,name`,[req.user.id,req.params.id,studentCode,name,hashed,encrypted]);
      created.push({...result.rows[0],tempPassword});
    }
    // اگر معلم‌ها از قبل برای این پایه کلاس درسی ساخته باشند، عضویت دانش‌آموزان تازه‌وارد خودکار ایجاد شود.
    await client.query(`INSERT INTO students(class_id,name,password,password_encrypted,must_change_password,password_last_changed,account_id)
      SELECT c.id,sa.name,sa.password,sa.password_encrypted,sa.must_change_password,sa.password_last_changed,sa.id
      FROM student_accounts sa JOIN classes c ON c.student_group_id=sa.group_id
      JOIN teachers t ON t.id=c.teacher_id AND t.admin_id=sa.admin_id
      WHERE sa.group_id=$1 AND sa.admin_id=$2
      ON CONFLICT DO NOTHING`,[req.params.id,req.user.id]);
    await client.query("COMMIT");
    res.json({ok:true,created,count:created.length});
  }catch(e){await client.query("ROLLBACK");console.error("Bulk student import:",e);res.status(500).json({ok:false,error:"ثبت گروهی دانش‌آموزان انجام نشد"});}
  finally{client.release();}
});
app.post("/api/admin/student-accounts/:id/password", authMiddleware("admin"), checkAdminSubscription, async (req,res)=>{
  const adminPassword=String(req.body?.adminPassword ?? "").normalize("NFC").trim();
  if(!(await verifyAccountPassword("admins",req.user.id,adminPassword)))return res.status(401).json({ok:false,error:"رمز عبور مدیر اشتباه است"});
  const result=await pool.query("SELECT password_encrypted FROM student_accounts WHERE id=$1 AND admin_id=$2",[req.params.id,req.user.id]);
  if(!result.rows.length)return res.status(404).json({ok:false,error:"دانش‌آموز پیدا نشد"});
  const password=decryptPassword(result.rows[0].password_encrypted);
  if(!password)return res.status(409).json({ok:false,error:"رمز قابل بازیابی نیست؛ رمز را بازنشانی کنید."});
  res.json({ok:true,password});
});
app.delete("/api/admin/student-accounts/:id", authMiddleware("admin"), checkAdminSubscription, async (req,res)=>{
  const result=await pool.query("DELETE FROM student_accounts WHERE id=$1 AND admin_id=$2 RETURNING id",[req.params.id,req.user.id]);
  if(!result.rows.length)return res.status(404).json({ok:false,error:"دانش‌آموز پیدا نشد"});
  res.json({ok:true});
});

// ساخت معلم
app.post("/api/admin/teachers", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const password = normalizePassword(req.body?.password);
  const schoolName = escapeStr(req.body?.schoolName);
  if (!username || !password) {
    return res.status(400).json({ ok: false, error: "نام کاربری و رمز الزامی است" });
  }
  const exists = await pool.query(
    "SELECT id FROM teachers WHERE admin_id = $1 AND username = $2",
    [req.user.id, username]
  );
  if (exists.rows.length) {
    return res.status(409).json({ ok: false, error: "این نام کاربری در مدرسه شما قبلاً استفاده شده است" });
  }
  const hashed = await bcrypt.hash(password, 10);
  const encrypted = encryptPassword(password);
  const result = await pool.query(
    `INSERT INTO teachers
     (admin_id, username, password, school_name, password_plain, password_encrypted,
      must_change_password, password_last_changed)
     VALUES ($1, $2, $3, $4, NULL, $5, false, NOW())
     RETURNING id, username, school_name`,
    [req.user.id, username, hashed, schoolName || req.body?.adminSchool || null, encrypted]
  );
  res.json({ ok: true, teacher: result.rows[0] });
});

// ویرایش اطلاعات پایه معلم از صفحه مستقل لیست معلمان
app.put("/api/admin/teachers/:id", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const teacherId = Number(req.params.id);
  const username = normalizeUsername(req.body?.username);
  const schoolName = escapeStr(req.body?.schoolName);
  if (!Number.isInteger(teacherId) || teacherId <= 0 || !username) {
    return res.status(400).json({ ok: false, error: "شناسه و نام کاربری معتبر الزامی است." });
  }
  const duplicate = await pool.query("SELECT id FROM teachers WHERE admin_id=$1 AND username=$2 AND id<>$3", [req.user.id, username, teacherId]);
  if (duplicate.rows.length) return res.status(409).json({ ok: false, error: "این نام کاربری برای معلم دیگری ثبت شده است." });
  const updated = await pool.query(
    "UPDATE teachers SET username=$1, school_name=$2 WHERE id=$3 AND admin_id=$4 RETURNING id,username,school_name",
    [username, schoolName || null, teacherId, req.user.id]
  );
  if (!updated.rows.length) return res.status(404).json({ ok: false, error: "معلم پیدا نشد." });
  return res.json({ ok: true, teacher: updated.rows[0] });
});

// بازنشانی رمز معلم توسط مدیر
app.post("/api/admin/teachers/:id/reset-password", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const adminPassword = String(req.body?.adminPassword ?? "").normalize("NFC").trim();
  if (!(await verifyAccountPassword("admins", req.user.id, adminPassword))) {
    return res.status(401).json({ ok: false, error: "رمز عبور مدیر اشتباه است" });
  }
  const newPassword = normalizePassword(req.body?.newPassword) || normalizePassword(crypto.randomBytes(5).toString("hex").toUpperCase());
  if (newPassword.length < 6) return res.status(400).json({ ok: false, error: "رمز باید حداقل ۶ کاراکتر باشد" });
  const hashed = await bcrypt.hash(newPassword, 10);
  const encrypted = encryptPassword(newPassword);
  const result = await pool.query(
    `UPDATE teachers SET password = $1, password_encrypted = $2,
     password_plain = NULL, password_last_changed = NOW(), must_change_password = false
     WHERE id = $3 AND admin_id = $4 RETURNING id`,
    [hashed, encrypted, req.params.id, req.user.id]
  );
  if (!result.rows.length) return res.status(404).json({ ok: false, error: "معلم پیدا نشد" });
  res.json({ ok: true, password: newPassword });
});

app.get("/api/admin/teacher-details/:id", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const teacherId = parseInt(req.params.id, 10);
  const check = await pool.query(
    "SELECT id, username, school_name FROM teachers WHERE id = $1 AND admin_id = $2",
    [teacherId, req.user.id]
  );
  if (!check.rows.length) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
  const teacher = check.rows[0];
  const classesRes = await pool.query("SELECT * FROM classes WHERE teacher_id = $1 ORDER BY id DESC", [teacherId]);
  const classes = classesRes.rows;
  let allStudentsCount = 0;
  const classesData = [];
  for (const cls of classes) {
    const studentsRes = await pool.query(
      "SELECT id, name FROM students WHERE class_id = $1 ORDER BY name",
      [cls.id]
    );
    allStudentsCount += studentsRes.rows.length;
    const gradesRes = await pool.query("SELECT * FROM grades WHERE class_id = $1 ORDER BY id DESC", [cls.id]);
    const attendanceRes = await pool.query(
      `SELECT a.*, s.name AS student_name
       FROM attendance a LEFT JOIN students s ON s.id = a.student_id
       WHERE a.class_id = $1 ORDER BY a.date DESC`,
      [cls.id]
    );
    classesData.push({
      ...cls, students: studentsRes.rows, grades: gradesRes.rows, attendance: attendanceRes.rows
    });
  }
  res.json({
    ok: true, teacher, classes: classesData,
    stats: { classesCount: classes.length, studentsCount: allStudentsCount }
  });
});

app.delete("/api/admin/teachers/:id", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  await pool.query("DELETE FROM teachers WHERE id = $1 AND admin_id = $2", [req.params.id, req.user.id]);
  res.json({ ok: true });
});

// ================== پنل معلم ==================
// پایه‌های ثبت‌شده توسط مدیر همان مدرسه
app.get("/api/teacher/student-groups", authMiddleware("teacher"), checkTeacherSubscription, async (req,res)=>{
  await ensureDefaultStudentGroups(req.user.schoolId);
  const result=await pool.query(`SELECT g.id,g.name,COUNT(sa.id)::int AS student_count
    FROM student_groups g LEFT JOIN student_accounts sa ON sa.group_id=g.id
    WHERE g.admin_id=$1 GROUP BY g.id ORDER BY g.id`,[req.user.schoolId]);
  res.json({ok:true,groups:result.rows});
});

app.get("/api/teacher/classes", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query(`
    SELECT c.*, (SELECT COUNT(*) FROM students WHERE class_id = c.id) AS student_count,
      g.name AS student_group_name
    FROM classes c LEFT JOIN student_groups g ON g.id=c.student_group_id
    WHERE c.teacher_id = $1 ORDER BY c.id DESC
  `, [req.user.id]);
  res.json({ ok: true, classes: result.rows });
});

app.post("/api/teacher/classes", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const name = escapeStr(req.body?.name);
  if (!name) return res.status(400).json({ ok: false, error: "نام کلاس الزامی است" });
  const groupId=req.body?.studentGroupId?Number(req.body.studentGroupId):null;
  if(!groupId)return res.status(400).json({ok:false,error:"لطفاً پایه/کلاس دانش‌آموزان را انتخاب کنید"});
  const groupCheck=await pool.query("SELECT id FROM student_groups WHERE id=$1 AND admin_id=$2",[groupId,req.user.schoolId]);
  if(!groupCheck.rows.length)return res.status(400).json({ok:false,error:"پایه انتخاب‌شده متعلق به مدرسه شما نیست"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const result=await client.query("INSERT INTO classes (teacher_id,name,subject,student_group_id) VALUES($1,$2,$3,$4) RETURNING *",[req.user.id,name,escapeStr(req.body?.subject),groupId]);
    await client.query(`INSERT INTO students(class_id,name,password,password_encrypted,must_change_password,password_last_changed,account_id)
      SELECT $1,sa.name,sa.password,sa.password_encrypted,sa.must_change_password,sa.password_last_changed,sa.id
      FROM student_accounts sa WHERE sa.group_id=$2 AND sa.admin_id=$3
      ON CONFLICT DO NOTHING`,[result.rows[0].id,groupId,req.user.schoolId]);
    await client.query("COMMIT");
    res.json({ok:true,class:result.rows[0]});
  }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
});

app.delete("/api/teacher/classes/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  await pool.query("DELETE FROM classes WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
  res.json({ ok: true });
});

app.get("/api/teacher/classes/:id/students", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  if (!(await verifyTeacherOwnsClass(req.user.id, req.params.id))) {
    return res.status(403).json({ ok: false, error: "دسترسی به این کلاس ندارید" });
  }
  const result = await pool.query(`SELECT s.id,s.name,COALESCE(sa.must_change_password,s.must_change_password) AS must_change_password,
      s.account_id,sa.student_code
    FROM students s LEFT JOIN student_accounts sa ON sa.id=s.account_id
    WHERE s.class_id=$1 ORDER BY s.name ASC`,[req.params.id]);
  const cls=await pool.query(`SELECT c.student_group_id,g.name AS student_group_name FROM classes c LEFT JOIN student_groups g ON g.id=c.student_group_id WHERE c.id=$1`,[req.params.id]);
  res.json({ok:true,students:result.rows,studentGroupId:cls.rows[0]?.student_group_id||null,studentGroupName:cls.rows[0]?.student_group_name||null});
});

// مشاهده رمز دانش‌آموز توسط معلم همان کلاس با تأیید رمز معلم
app.post("/api/teacher/students/:id/password", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const teacherPassword = String(req.body?.teacherPassword ?? "").normalize("NFC").trim();
  if (!(await verifyAccountPassword("teachers", req.user.id, teacherPassword))) {
    return res.status(401).json({ ok: false, error: "رمز عبور معلم اشتباه است" });
  }
  const result = await pool.query(`
    SELECT COALESCE(sa.password_encrypted,s.password_encrypted) AS password_encrypted
    FROM students s JOIN classes c ON c.id=s.class_id
    LEFT JOIN student_accounts sa ON sa.id=s.account_id
    WHERE s.id=$1 AND c.teacher_id=$2
  `, [req.params.id, req.user.id]);
  if (!result.rows.length) return res.status(404).json({ ok: false, error: "دانش‌آموز پیدا نشد" });
  const password = decryptPassword(result.rows[0].password_encrypted);
  if (!password) {
    return res.status(409).json({ ok: false, error: "رمز قبلی قابل بازیابی نیست؛ رمز دانش‌آموز را بازنشانی کنید." });
  }
  res.json({ ok: true, password });
});

app.post("/api/teacher/classes/:id/students", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  if (!(await verifyTeacherOwnsClass(req.user.id, req.params.id))) {
    return res.status(403).json({ ok: false, error: "دسترسی به این کلاس ندارید" });
  }
  const classGroup=await pool.query("SELECT student_group_id FROM classes WHERE id=$1",[req.params.id]);
  if(classGroup.rows[0]?.student_group_id)return res.status(400).json({ok:false,error:"دانش‌آموزان این کلاس از فهرست مدرسه تأمین می‌شوند؛ برای تغییر فهرست با مدیر هماهنگ کنید."});
  let names = Array.isArray(req.body?.names) ? req.body.names : [req.body?.name];
  names = names.map(n => escapeStr(n)).filter(Boolean);
  if (!names.length) return res.status(400).json({ ok: false, error: "نام دانش‌آموز را وارد کنید" });

  const created = [];
  for (const name of names) {
    const tempPassword = normalizePassword(crypto.randomBytes(4).toString("hex").toUpperCase());
    const hashed = await bcrypt.hash(tempPassword, 10);
    const encrypted = encryptPassword(tempPassword);
    const result = await pool.query(
      `INSERT INTO students
       (class_id, name, password, password_encrypted, must_change_password, password_last_changed)
       VALUES ($1, $2, $3, $4, true, NOW()) RETURNING id, name`,
      [req.params.id, name, hashed, encrypted]
    );
    created.push({ ...result.rows[0], tempPassword });
  }
  res.json({ ok: true, created });
});

app.post("/api/teacher/reset-student-password/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req,res)=>{
  const tempPassword=normalizePassword(crypto.randomBytes(4).toString("hex").toUpperCase());
  const hashed=await bcrypt.hash(tempPassword,10);const encrypted=encryptPassword(tempPassword);
  const membership=await pool.query(`SELECT s.id,s.account_id FROM students s JOIN classes c ON c.id=s.class_id WHERE s.id=$1 AND c.teacher_id=$2`,[req.params.id,req.user.id]);
  if(!membership.rows.length)return res.status(404).json({ok:false,error:"دانش‌آموز پیدا نشد یا متعلق به کلاس شما نیست"});
  if(membership.rows[0].account_id){
    await pool.query(`UPDATE student_accounts SET password=$1,password_encrypted=$2,must_change_password=true,password_last_changed=NOW() WHERE id=$3`,[hashed,encrypted,membership.rows[0].account_id]);
    await pool.query(`UPDATE students SET password=$1,password_encrypted=$2,must_change_password=true,password_last_changed=NOW() WHERE account_id=$3`,[hashed,encrypted,membership.rows[0].account_id]);
  }else{
    await pool.query(`UPDATE students SET password=$1,password_encrypted=$2,must_change_password=true,password_last_changed=NOW() WHERE id=$3`,[hashed,encrypted,req.params.id]);
  }
  res.json({ok:true,tempPassword});
});

app.delete("/api/teacher/students/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  await pool.query(
    `DELETE FROM students WHERE id = $1
     AND class_id IN (SELECT id FROM classes WHERE teacher_id = $2)`,
    [req.params.id, req.user.id]
  );
  res.json({ ok: true });
});

app.get("/api/teacher/classes/:id/grades", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  if (!(await verifyTeacherOwnsClass(req.user.id, req.params.id))) {
    return res.status(403).json({ ok: false, error: "دسترسی به این کلاس ندارید" });
  }
  const result = await pool.query("SELECT * FROM grades WHERE class_id = $1 ORDER BY id DESC", [req.params.id]);
  res.json({ ok: true, grades: result.rows });
});

app.post("/api/teacher/classes/:id/grades", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  if (!(await verifyTeacherOwnsClass(req.user.id, req.params.id))) {
    return res.status(403).json({ ok: false, error: "دسترسی به این کلاس ندارید" });
  }
  const studentCheck = await pool.query(
    "SELECT name FROM students WHERE id = $1 AND class_id = $2",
    [req.body?.studentId, req.params.id]
  );
  if (!studentCheck.rows.length) return res.status(404).json({ ok: false, error: "دانش‌آموز پیدا نشد" });
  const result = await pool.query(
    `INSERT INTO grades (class_id, student_id, student_name, grade, date)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [
      req.params.id, req.body.studentId, studentCheck.rows[0].name,
      req.body.grade, escapeStr(req.body.date) || new Date().toISOString().split("T")[0]
    ]
  );
  res.json({ ok: true, grade: result.rows[0] });
});

app.delete("/api/teacher/grades/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  await pool.query(
    `DELETE FROM grades WHERE id = $1
     AND class_id IN (SELECT id FROM classes WHERE teacher_id = $2)`,
    [req.params.id, req.user.id]
  );
  res.json({ ok: true });
});

app.get("/api/teacher/classes/:id/attendance", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  if (!(await verifyTeacherOwnsClass(req.user.id, req.params.id))) {
    return res.status(403).json({ ok: false, error: "دسترسی به این کلاس ندارید" });
  }
  const date = escapeStr(req.query.date);
  let query = "SELECT * FROM attendance WHERE class_id = $1";
  const params = [req.params.id];
  if (date) { query += " AND date = $2"; params.push(date); }
  const result = await pool.query(query, params);
  res.json({ ok: true, attendance: result.rows });
});

app.post("/api/teacher/classes/:id/attendance", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  if (!(await verifyTeacherOwnsClass(req.user.id, req.params.id))) {
    return res.status(403).json({ ok: false, error: "دسترسی به این کلاس ندارید" });
  }
  const studentCheck = await pool.query(
    "SELECT id FROM students WHERE id = $1 AND class_id = $2",
    [req.body?.studentId, req.params.id]
  );
  if (!studentCheck.rows.length) return res.status(404).json({ ok: false, error: "دانش‌آموز پیدا نشد" });
  if (req.body.status === "empty") {
    await pool.query("DELETE FROM attendance WHERE student_id = $1 AND date = $2", [req.body.studentId, req.body.date]);
    return res.json({ ok: true });
  }
  const result = await pool.query(
    `INSERT INTO attendance (class_id, student_id, date, status)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (student_id, date) DO UPDATE SET status = $4 RETURNING *`,
    [req.params.id, req.body.studentId, req.body.date, req.body.status]
  );
  res.json({ ok: true, attendance: result.rows[0] });
});

// ================== گزارش‌گیری معلم ==================
app.get("/api/teacher/reports", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  try {
    const period = String(req.query.period || "daily");
    const allowedPeriods = ["daily", "weekly", "monthly", "yearly"];

    if (!allowedPeriods.includes(period)) {
      return res.status(400).json({ ok: false, error: "نوع گزارش نامعتبر است" });
    }

    // تاریخ مرجع گزارش؛ در صورت ارسال نشدن، امروز در نظر گرفته می‌شود.
    const dateInput = String(req.query.date || new Date().toISOString().slice(0, 10));

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
      return res.status(400).json({ ok: false, error: "فرمت تاریخ نامعتبر است" });
    }

    const referenceDate = new Date(`${dateInput}T12:00:00Z`);
    if (Number.isNaN(referenceDate.getTime()) ||
        referenceDate.toISOString().slice(0, 10) !== dateInput) {
      return res.status(400).json({ ok: false, error: "تاریخ واردشده معتبر نیست" });
    }

    let startDate = new Date(referenceDate);
    let endDate = new Date(referenceDate);

    if (period === "weekly") {
      const day = startDate.getUTCDay();
      const difference = day === 0 ? 6 : day - 1;
      startDate.setUTCDate(startDate.getUTCDate() - difference);
      endDate = new Date(startDate);
      endDate.setUTCDate(endDate.getUTCDate() + 6);
    } else if (period === "monthly") {
      startDate = new Date(Date.UTC(
        referenceDate.getUTCFullYear(),
        referenceDate.getUTCMonth(),
        1
      ));
      endDate = new Date(Date.UTC(
        referenceDate.getUTCFullYear(),
        referenceDate.getUTCMonth() + 1,
        0
      ));
    } else if (period === "yearly") {
      startDate = new Date(Date.UTC(referenceDate.getUTCFullYear(), 0, 1));
      endDate = new Date(Date.UTC(referenceDate.getUTCFullYear(), 11, 31));
    }

    const start = startDate.toISOString().slice(0, 10);
    const end = endDate.toISOString().slice(0, 10);

    // فقط کلاس‌های متعلق به معلم وارد گزارش می‌شوند.
    let classesQuery = `
      SELECT id, name, subject
      FROM classes
      WHERE teacher_id = $1
    `;
    const classParams = [req.user.id];

    if (req.query.classId) {
      const classId = parseInt(req.query.classId, 10);
      if (!Number.isInteger(classId) || classId <= 0) {
        return res.status(400).json({ ok: false, error: "شناسه کلاس نامعتبر است" });
      }
      classesQuery += " AND id = $2";
      classParams.push(classId);
    }

    classesQuery += " ORDER BY name";
    const classesResult = await pool.query(classesQuery, classParams);
    const classes = [];

    let totalStudents = 0;
    let totalGrades = 0;
    let totalPresent = 0;
    let totalAbsent = 0;
    let totalLate = 0;

    for (const cls of classesResult.rows) {
      const studentsResult = await pool.query(
        `SELECT id, name FROM students
         WHERE class_id = $1 ORDER BY name`,
        [cls.id]
      );

      const gradesResult = await pool.query(
        `SELECT id, student_id, student_name, grade, date
         FROM grades
         WHERE class_id = $1 AND date >= $2 AND date <= $3
         ORDER BY date, id`,
        [cls.id, start, end]
      );

      const attendanceResult = await pool.query(
        `SELECT id, student_id, date, status
         FROM attendance
         WHERE class_id = $1 AND date >= $2 AND date <= $3
         ORDER BY date, id`,
        [cls.id, start, end]
      );

      const students = studentsResult.rows.map(student => {
        const studentGrades = gradesResult.rows.filter(
          item => Number(item.student_id) === Number(student.id)
        );

        const studentAttendance = attendanceResult.rows.filter(
          item => Number(item.student_id) === Number(student.id)
        );

        const attendanceStats = {
          present: studentAttendance.filter(a =>
            ["present", "حاضر"].includes(String(a.status).toLowerCase())
          ).length,
          absent: studentAttendance.filter(a =>
            ["absent", "غایب"].includes(String(a.status).toLowerCase())
          ).length,
          late: studentAttendance.filter(a =>
            ["late", "تاخیر", "تأخیر"].includes(String(a.status).toLowerCase())
          ).length,
          other: studentAttendance.filter(a =>
            !["present", "حاضر", "absent", "غایب", "late", "تاخیر", "تأخیر"]
              .includes(String(a.status).toLowerCase())
          ).length
        };

        const gradeValues = studentGrades
          .map(g => Number(g.grade))
          .filter(Number.isFinite);

        const average = gradeValues.length
          ? Number((gradeValues.reduce((sum, value) => sum + value, 0) / gradeValues.length).toFixed(2))
          : null;

        totalStudents++;
        totalGrades += studentGrades.length;
        totalPresent += attendanceStats.present;
        totalAbsent += attendanceStats.absent;
        totalLate += attendanceStats.late;

        return {
          id: student.id,
          name: student.name,
          grades: studentGrades,
          average,
          attendance: studentAttendance,
          attendanceStats
        };
      });

      classes.push({
        id: cls.id,
        name: cls.name,
        subject: cls.subject,
        students,
        studentCount: students.length,
        gradeCount: gradesResult.rows.length,
        attendanceCount: attendanceResult.rows.length
      });
    }

    res.json({
      ok: true,
      period,
      startDate: start,
      endDate: end,
      classes,
      summary: {
        classesCount: classes.length,
        studentsCount: totalStudents,
        gradesCount: totalGrades,
        presentCount: totalPresent,
        absentCount: totalAbsent,
        lateCount: totalLate
      }
    });
  } catch (error) {
    console.error("Teacher report error:", error);
    res.status(500).json({ ok: false, error: "خطا در تهیه گزارش" });
  }
});

// تکالیف
app.get("/api/teacher/assignments", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query(
    "SELECT * FROM assignments WHERE teacher_id = $1 ORDER BY created_at DESC",
    [req.user.id]
  );
  res.json({ ok: true, assignments: result.rows });
});
app.post("/api/teacher/assignments", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query(
    `INSERT INTO assignments (teacher_id, class_name, title, description, due_date)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [
      req.user.id, escapeStr(req.body.className), escapeStr(req.body.title),
      escapeStr(req.body.description), escapeStr(req.body.dueDate)
    ]
  );
  res.json({ ok: true, assignment: result.rows[0] });
});
app.delete("/api/teacher/assignments/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  await pool.query("DELETE FROM assignments WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
  res.json({ ok: true });
});

// رویدادها
app.get("/api/teacher/events", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query(
    "SELECT * FROM events WHERE teacher_id = $1 ORDER BY date DESC",
    [req.user.id]
  );
  res.json({ ok: true, events: result.rows });
});
app.post("/api/teacher/events", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query(
    `INSERT INTO events (teacher_id, class_name, title, description, date)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [
      req.user.id, escapeStr(req.body.className), escapeStr(req.body.title),
      escapeStr(req.body.description), escapeStr(req.body.date)
    ]
  );
  res.json({ ok: true, event: result.rows[0] });
});
app.delete("/api/teacher/events/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  await pool.query("DELETE FROM events WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
  res.json({ ok: true });
});

// پنل دانش‌آموز؛ حساب‌های جدید تمام درس‌ها و کلاس‌های متصل را یکجا می‌بینند
app.get("/api/student/grades", authMiddleware("student"), async (req,res)=>{
  const result=req.user.studentAccountId
    ? await pool.query(`SELECT gr.*,c.name AS class_name,c.subject,t.username AS teacher_name FROM grades gr JOIN students s ON s.id=gr.student_id JOIN classes c ON c.id=gr.class_id JOIN teachers t ON t.id=c.teacher_id WHERE s.account_id=$1 ORDER BY gr.date DESC,gr.id DESC`,[req.user.studentAccountId])
    : await pool.query(`SELECT gr.*,c.name AS class_name,c.subject,t.username AS teacher_name FROM grades gr LEFT JOIN classes c ON c.id=gr.class_id LEFT JOIN teachers t ON t.id=c.teacher_id WHERE gr.student_id=$1 ORDER BY gr.date DESC`,[req.user.id]);
  res.json({ok:true,grades:result.rows});
});
app.get("/api/student/attendance", authMiddleware("student"), async (req,res)=>{
  const result=req.user.studentAccountId
    ? await pool.query(`SELECT a.*,c.name AS class_name,c.subject,t.username AS teacher_name FROM attendance a JOIN students s ON s.id=a.student_id JOIN classes c ON c.id=a.class_id JOIN teachers t ON t.id=c.teacher_id WHERE s.account_id=$1 ORDER BY a.date DESC`,[req.user.studentAccountId])
    : await pool.query(`SELECT a.*,c.name AS class_name,c.subject,t.username AS teacher_name FROM attendance a LEFT JOIN classes c ON c.id=a.class_id LEFT JOIN teachers t ON t.id=c.teacher_id WHERE a.student_id=$1 ORDER BY a.date DESC`,[req.user.id]);
  res.json({ok:true,attendance:result.rows});
});
app.get("/api/student/classes", authMiddleware("student"), async (req,res)=>{
  const result=req.user.studentAccountId
    ? await pool.query(`SELECT c.id,c.name,c.subject,t.username AS teacher_name,g.name AS group_name FROM students s JOIN classes c ON c.id=s.class_id JOIN teachers t ON t.id=c.teacher_id LEFT JOIN student_groups g ON g.id=c.student_group_id WHERE s.account_id=$1 ORDER BY c.id`,[req.user.studentAccountId])
    : await pool.query(`SELECT c.id,c.name,c.subject,t.username AS teacher_name FROM students s JOIN classes c ON c.id=s.class_id JOIN teachers t ON t.id=c.teacher_id WHERE s.id=$1`,[req.user.id]);
  res.json({ok:true,classes:result.rows});
});
app.get("/api/student/assignments", authMiddleware("student"), async (req,res)=>{
  const result=req.user.studentAccountId
    ? await pool.query(`SELECT DISTINCT a.*,t.username AS teacher_name FROM students s JOIN classes c ON c.id=s.class_id JOIN assignments a ON a.teacher_id=(SELECT teacher_id FROM classes WHERE id=s.class_id) AND (a.class_name=c.name OR a.class_name IS NULL OR a.class_name='') JOIN teachers t ON t.id=a.teacher_id WHERE s.account_id=$1 ORDER BY a.created_at DESC`,[req.user.studentAccountId])
    : await pool.query(`SELECT a.*,t.username AS teacher_name FROM classes c JOIN assignments a ON a.class_name=c.name JOIN teachers t ON t.id=a.teacher_id JOIN students s ON s.class_id=c.id WHERE s.id=$1 ORDER BY a.created_at DESC`,[req.user.id]);
  res.json({ok:true,assignments:result.rows});
});
app.get("/api/student/events", authMiddleware("student"), async (req,res)=>{
  const result=req.user.studentAccountId
    ? await pool.query(`SELECT DISTINCT e.*,t.username AS teacher_name FROM students s JOIN classes c ON c.id=s.class_id JOIN events e ON e.teacher_id=(SELECT teacher_id FROM classes WHERE id=s.class_id) AND (e.class_name=c.name OR e.class_name IS NULL OR e.class_name='') JOIN teachers t ON t.id=e.teacher_id WHERE s.account_id=$1 ORDER BY e.date DESC`,[req.user.studentAccountId])
    : await pool.query(`SELECT e.*,t.username AS teacher_name FROM students s JOIN classes c ON c.id=s.class_id JOIN events e ON e.teacher_id=c.teacher_id AND (e.class_name=c.name OR e.class_name='') JOIN teachers t ON t.id=e.teacher_id WHERE s.id=$1 ORDER BY e.date DESC`,[req.user.id]);
  res.json({ok:true,events:result.rows});
});

// صفحه تعیین رمز مدیر از لینک امن و یک‌بارمصرفی که ربات بله می‌فرستد.
app.get("/set-admin-password", (req, res) => {
  const token = String(req.query?.token || "").trim();
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    return res.status(400).send("لینک تعیین رمز معتبر نیست یا ناقص است.");
  }
  res.type("html").send(`<!doctype html>
<html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>تعیین رمز مدیر مدرسه</title>
<style>body{font-family:Tahoma,Arial,sans-serif;background:#f4f6f8;margin:0;padding:24px;color:#17202a}.card{max-width:420px;margin:8vh auto;background:#fff;padding:24px;border-radius:14px;box-shadow:0 8px 30px #0001}label{display:block;margin:14px 0 6px}input,button{box-sizing:border-box;width:100%;padding:12px;border:1px solid #ccd3da;border-radius:8px;font-size:16px}button{margin-top:18px;background:#087f5b;color:white;border:0;cursor:pointer}#message{margin-top:14px;line-height:1.8}</style></head>
<body><main class="card"><h2>تعیین رمز مدیر مدرسه</h2><p>برای امنیت حساب، رمز جدید خود را وارد کنید. این لینک فقط یک‌بار و تا ۲۴ ساعت معتبر است.</p>
<form id="setup"><label for="password">رمز جدید (حداقل ۸ نویسه)</label><input id="password" type="password" minlength="8" maxlength="128" autocomplete="new-password" required>
<label for="confirm">تکرار رمز جدید</label><input id="confirm" type="password" minlength="8" maxlength="128" autocomplete="new-password" required>
<button type="submit">ثبت رمز</button></form><div id="message" role="status"></div></main>
<script>const token=${JSON.stringify(token)};const form=document.getElementById('setup');const message=document.getElementById('message');form.addEventListener('submit',async e=>{e.preventDefault();const password=document.getElementById('password').value;const confirm=document.getElementById('confirm').value;if(password!==confirm){message.textContent='تکرار رمز با رمز جدید یکسان نیست.';return;}const button=form.querySelector('button');button.disabled=true;try{const response=await fetch('/api/auth/admin-password-setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,password})});const data=await response.json();message.textContent=data.message||data.error||(response.ok?'رمز با موفقیت ثبت شد.':'ثبت رمز انجام نشد.');if(response.ok)form.remove();}catch(err){message.textContent='ارتباط با سرور برقرار نشد. لطفاً بعداً دوباره تلاش کنید.';}finally{button.disabled=false;}});</script></body></html>`);
});

// ثبت رمز مدیر با توکن تصادفی هش‌شده، زمان‌دار و یک‌بارمصرف.
app.post("/api/auth/admin-password-setup", async (req, res) => {
  const rawToken = String(req.body?.token || "").trim();
  const password = normalizePassword(req.body?.password);
  if (!/^[a-f0-9]{64}$/i.test(rawToken)) {
    return res.status(400).json({ ok: false, error: "لینک تعیین رمز معتبر نیست." });
  }
  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({ ok: false, error: "رمز باید بین ۸ تا ۱۲۸ نویسه باشد." });
  }

  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tokenResult = await client.query(
      `SELECT token_hash, admin_id FROM bale_admin_password_setup_tokens
       WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>NOW()
       FOR UPDATE`, [tokenHash]
    );
    if (!tokenResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({ ok: false, error: "این لینک منقضی شده یا قبلاً استفاده شده است. از ربات بله لینک تازه دریافت کنید." });
    }

    const adminId = tokenResult.rows[0].admin_id;
    const passwordHash = await bcrypt.hash(password, 12);
    const encryptedPassword = encryptPassword(password);
    const updated = await client.query(
      `UPDATE admins SET password=$1, password_encrypted=$2,
         password_setup_completed=TRUE, must_change_password=FALSE,
         password_last_changed=NOW()
       WHERE id=$3 RETURNING id`,
      [passwordHash, encryptedPassword, adminId]
    );
    if (!updated.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, error: "حساب مدیر پیدا نشد." });
    }
    await client.query(
      `UPDATE bale_admin_password_setup_tokens SET consumed_at=NOW()
       WHERE token_hash=$1 AND consumed_at IS NULL`, [tokenHash]
    );
    await client.query("COMMIT");
    return res.json({ ok: true, message: "رمز عبور با موفقیت ثبت شد. اکنون می‌توانید وارد سامانه شوید." });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Admin password setup error:", error);
    return res.status(500).json({ ok: false, error: "ثبت رمز به دلیل خطای سرور انجام نشد. لطفاً دوباره تلاش کنید." });
  } finally {
    client.release();
  }
});

app.use((req, res) => res.status(404).json({ ok: false, error: "مسیر پیدا نشد" }));

// خطای کنترل‌نشده APIها را به پاسخ JSON تبدیل می‌کند
app.use((err, req, res, next) => {
  console.error("API Error:", err);
  if (res.headersSent) return next(err);
  res.status(500).json({ ok: false, error: "خطای داخلی سرور" });
});

async function buildDailyDigest({ pool, userId, schoolId, role, type, date, timezone }) {
  const tasksResult = await pool.query(
    `SELECT title, status
       FROM bale_daily_tasks
      WHERE school_id = $1 AND user_id = $2 AND role = $3
        AND due_date = $4::date AND status <> 'cancelled'
      ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at`,
    [schoolId, userId, role, date]
  );

  const activityResult = await pool.query(
    `SELECT COUNT(*)::int AS count
       FROM bale_daily_activity
      WHERE school_id = $1 AND user_id = $2 AND role = $3
        AND created_at::date = $4::date`,
    [schoolId, userId, role, date]
  );

  const scheduleResult = await pool.query(
    `SELECT s.starts_at,s.ends_at,s.title,s.subject,s.room,c.name AS class_name
       FROM bale_class_schedules s JOIN classes c ON c.id=s.class_id
      WHERE s.school_id=$1 AND s.weekday=EXTRACT(DOW FROM $2::date)::int
        AND ($3='admin' OR s.teacher_id=$4)
      ORDER BY s.starts_at`,
    [schoolId, date, role, userId]
  );

  const calendarResult = await pool.query(
    `SELECT title,event_type,starts_at,all_day
       FROM bale_school_calendar
      WHERE school_id=$1 AND (starts_at AT TIME ZONE $5)::date=$2::date
        AND ($3='admin' OR visibility IN ('school','staff') OR
             (visibility='class' AND class_id IN (SELECT id FROM classes WHERE teacher_id=$4)))
      ORDER BY starts_at`,
    [schoolId, date, role, userId, timezone || "Asia/Tehran"]
  );

  const attendanceResult = role === "teacher"
    ? await pool.query(
        `SELECT c.name,
           (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id) AS students_count,
           (SELECT COUNT(*) FROM attendance a WHERE a.class_id=c.id AND a.date=$2) AS attendance_count
         FROM classes c WHERE c.teacher_id=$1 ORDER BY c.name`, [userId, date])
    : await pool.query(
        `SELECT c.name,t.username AS teacher_name,
           (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id) AS students_count,
           (SELECT COUNT(*) FROM attendance a WHERE a.class_id=c.id AND a.date=$2) AS attendance_count
         FROM classes c JOIN teachers t ON t.id=c.teacher_id WHERE t.admin_id=$1 ORDER BY c.name`, [schoolId, date]);

  const pending = tasksResult.rows.filter(task => task.status === "pending");
  const completed = tasksResult.rows.filter(task => task.status === "completed");
  const heading = {
    morning: "☀️ خلاصه صبحگاهی",
    reminder: "⏰ یادآوری کارهای امروز",
    evening: "🌙 جمع‌بندی پایان روز"
  }[type] || "📋 خلاصه روزانه";
  const lines = [heading, `📅 تاریخ: ${date}`, ""];

  if (pending.length) {
    lines.push(`📝 کارهای باقی‌مانده: ${pending.length}`);
    for (const task of pending.slice(0, 10)) lines.push(`• ${task.title}`);
  } else {
    lines.push("✅ کارِ درانتظاری برای امروز ثبت نشده است.");
  }
  if (completed.length) lines.push(`\n✔️ کارهای تکمیل‌شده: ${completed.length}`);

  lines.push("\n🗓 برنامه کلاس‌های امروز:");
  if (scheduleResult.rows.length) {
    for (const item of scheduleResult.rows.slice(0, 8)) {
      const start = String(item.starts_at).slice(0, 5);
      const end = String(item.ends_at).slice(0, 5);
      lines.push(`• ${start} تا ${end} | ${item.class_name} | ${item.subject || item.title}${item.room ? ` | ${item.room}` : ""}`);
    }
  } else lines.push("• برنامه‌ای برای امروز ثبت نشده است.");

  if (calendarResult.rows.length) {
    lines.push("\n📅 رویدادهای امروز:");
    for (const event of calendarResult.rows.slice(0, 6)) lines.push(`• ${event.all_day ? "تمام‌روز" : new Date(event.starts_at).toLocaleTimeString("fa-IR", { timeZone: timezone || "Asia/Tehran", hour: "2-digit", minute: "2-digit" })} | ${event.title}`);
  }

  const incompleteClasses = attendanceResult.rows.filter(item => Number(item.attendance_count) < Number(item.students_count));
  if (incompleteClasses.length) {
    lines.push(`\n📋 کلاس‌های دارای حضور و غیاب ناقص: ${incompleteClasses.length}`);
    for (const item of incompleteClasses.slice(0, 8)) lines.push(`• ${item.name}${item.teacher_name ? ` (معلم: ${item.teacher_name})` : ""} — ${item.attendance_count}/${item.students_count}`);
  } else lines.push("\n✅ حضور و غیاب کلاس‌ها کامل است.");

  lines.push(`\n📌 فعالیت‌های ثبت‌شده امروز: ${activityResult.rows[0]?.count || 0}`);
  if (tasksResult.rows.length > 10) lines.push(`\nو ${tasksResult.rows.length - 10} مورد دیگر...`);
  return lines.join("\n");
}

initDB()
  .then(() => {
    // فعال‌سازی ارسال اعلان‌ها و خلاصه‌های روزانه پس از آماده‌شدن دیتابیس
    startDailyScheduler({
      pool,
      sendMessage: sendBaleNotification,
      resolveBaleUserId: args => resolveBaleChatId(pool, args),
      buildDigest: buildDailyDigest,
      runMaintenance: async () => {
        await queueMissingAttendanceReminders(pool);
        await queueCalendarEventReminders(pool);
      },
      intervalMs: 60_000
    });

    app.listen(PORT, "0.0.0.0", () => console.log(`✅ Server is running on port ${PORT}`));
  })
  .catch(err => {
    console.error("❌ Server startup failed:", err);
    process.exit(1);
  });
