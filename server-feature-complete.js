// server.js — بک‌اند سامانه هوشمند مدیریت مدرسه
import express from "express";
import cors from "cors";
import pg from "pg";
import "dotenv/config";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";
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
const __dirname = path.dirname(fileURLToPath(import.meta.url));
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
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS display_name TEXT`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS phone TEXT`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE`);
    await pool.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE`);
    await pool.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS password_encrypted TEXT`);
    await pool.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS password_setup_completed BOOLEAN DEFAULT TRUE`);
    await pool.query(`CREATE TABLE IF NOT EXISTS bale_admin_password_setup_tokens (
      token_hash TEXT PRIMARY KEY,
      admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
      bale_user_id TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_bale_admin_password_setup_admin ON bale_admin_password_setup_tokens(admin_id, expires_at DESC)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS bale_teacher_management_logs (
      id BIGSERIAL PRIMARY KEY,
      admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
      teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
      performed_by_bale_user_id TEXT NOT NULL,
      action VARCHAR(40) NOT NULL,
      details JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_bale_teacher_management_logs_admin ON bale_teacher_management_logs(admin_id, created_at DESC)`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE`);
    await pool.query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE`);
    await pool.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS password_last_changed TIMESTAMP`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS password_last_changed TIMESTAMP`);
    await pool.query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS password_last_changed TIMESTAMP`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS password_plain VARCHAR(255)`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS password_encrypted TEXT`);
    await pool.query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS password_encrypted TEXT`);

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
const normalizePassword = (s) => String(s ?? "").trim();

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
      `SELECT a.subscription_active, a.subscription_expires_at, COALESCE(t.is_active, TRUE) AS is_active
       FROM teachers t JOIN admins a ON t.admin_id = a.id WHERE t.id = $1`,
      [req.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ ok: false, error: "معلم پیدا نشد" });
    const admin = result.rows[0];
    if (!admin.is_active) return res.status(403).json({ ok: false, error: "حساب معلم غیرفعال است" });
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

// احراز هویت دستیار روزانه: فقط مدیر و معلم با اشتراک معتبر
function dailyAssistantAuth(req, res, next) {
  return authMiddleware()(req, res, async () => {
    try {
      // تکمیل schoolId برای توکن‌های قدیمی صادرشده پیش از افزودن این فیلد
      if (!req.user.schoolId && req.user.role === "admin") {
        req.user.schoolId = String(req.user.id);
      } else if (!req.user.schoolId && req.user.role === "teacher") {
        const school = await pool.query("SELECT admin_id FROM teachers WHERE id=$1", [req.user.id]);
        if (school.rows[0]?.admin_id) req.user.schoolId = String(school.rows[0].admin_id);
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

// وضعیت اتصال حساب جاری به ربات بله
app.get("/api/daily-assistant/bale-link-status", dailyAssistantAuth, async (req, res) => {
  try {
    const role = String(req.user.role);
    const userId = String(req.user.id);
    const schoolId = String(req.user.schoolId || (role === "admin" ? userId : ""));
    const result = await pool.query(
      `SELECT bale_user_id, linked_at, updated_at
         FROM bale_account_links
        WHERE school_id=$1 AND user_id=$2 AND role=$3`,
      [schoolId, userId, role]
    );
    res.json({ success: true, linked: result.rows.length > 0, data: result.rows[0] || null });
  } catch (error) {
    console.error("Bale link status error:", error);
    res.status(500).json({ success: false, message: "دریافت وضعیت اتصال انجام نشد." });
  }
});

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

async function verifyAccountPassword(table, id, password) {
  if (!["admins", "teachers"].includes(table)) return false;
  const result = await pool.query(`SELECT password FROM ${table} WHERE id = $1`, [id]);
  if (!result.rows.length) return false;
  return bcrypt.compare(password, result.rows[0].password);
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

// صفحه امن تعیین رمز مدیر پس از تأیید خرید اشتراک
app.get("/set-admin-password", (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.set("Pragma", "no-cache");
  res.sendFile(path.join(__dirname, "set-admin-password.html"));
});

app.post("/api/auth/set-admin-password", async (req, res) => {
  const tokenValue = String(req.body?.token || "").trim();
  const password = normalizePassword(req.body?.password);
  const confirmPassword = normalizePassword(req.body?.confirmPassword);
  if (!/^[a-f0-9]{64}$/i.test(tokenValue)) {
    return res.status(400).json({ ok: false, error: "پیوند تعیین رمز معتبر نیست" });
  }
  if (password.length < 8 || password.length > 72) {
    return res.status(400).json({ ok: false, error: "رمز باید بین ۸ تا ۷۲ کاراکتر باشد" });
  }
  if (password !== confirmPassword) {
    return res.status(400).json({ ok: false, error: "تکرار رمز با رمز اصلی یکسان نیست" });
  }

  const tokenHash = crypto.createHash("sha256").update(tokenValue).digest("hex");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT t.admin_id, t.expires_at, t.consumed_at
       FROM bale_admin_password_setup_tokens t
       WHERE t.token_hash=$1 FOR UPDATE`, [tokenHash]
    );
    const setup = found.rows[0];
    if (!setup || setup.consumed_at || new Date(setup.expires_at) <= new Date()) {
      await client.query("ROLLBACK");
      return res.status(410).json({ ok: false, error: "پیوند منقضی یا قبلاً استفاده شده است. در ربات /start را ارسال کنید تا پیوند تازه بگیرید." });
    }
    const hashed = await bcrypt.hash(password, 10);
    await client.query(
      `UPDATE admins SET password=$1, password_encrypted=$2,
       password_setup_completed=true, must_change_password=false,
       password_last_changed=NOW() WHERE id=$3`,
      [hashed, encryptPassword(password), setup.admin_id]
    );
    await client.query(
      `UPDATE bale_admin_password_setup_tokens SET consumed_at=NOW() WHERE token_hash=$1`,
      [tokenHash]
    );
    await client.query("COMMIT");
    return res.json({ ok: true, message: "رمز مدیر با موفقیت تعیین شد. اکنون می‌توانید وارد سامانه شوید." });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Admin password setup error:", error);
    return res.status(500).json({ ok: false, error: "ثبت رمز انجام نشد. دوباره تلاش کنید." });
  } finally {
    client.release();
  }
});

// ورود مدیر
app.post("/api/login/admin", async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const password = normalizePassword(req.body?.password);
  const result = await pool.query("SELECT * FROM admins WHERE username = $1", [username]);
  if (!result.rows.length) return res.status(401).json({ ok: false, error: "نام کاربری یا رمز اشتباه" });
  const admin = result.rows[0];
  if (!(await bcrypt.compare(password, admin.password))) {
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
  const password = normalizePassword(req.body?.password);
  const result = await pool.query(`
    SELECT t.*, a.subscription_active, a.subscription_expires_at
    FROM teachers t JOIN admins a ON t.admin_id = a.id
    WHERE t.username = $1 AND COALESCE(t.is_active, TRUE)=TRUE
      AND (t.school_name = $2 OR a.school_name = $2)
  `, [username, schoolName]);
  if (!result.rows.length) {
    return res.status(401).json({ ok: false, error: "نام مدرسه، نام کاربری یا رمز اشتباه است" });
  }
  const teacher = result.rows[0];
  if (!(await bcrypt.compare(password, teacher.password))) {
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

// ورود دانش‌آموز
app.post("/api/login/student", async (req, res) => {
  const className = escapeStr(req.body?.className);
  const name = escapeStr(req.body?.name);
  const password = normalizePassword(req.body?.password);
  const classResult = await pool.query("SELECT id FROM classes WHERE TRIM(name) = $1", [className]);
  if (!classResult.rows.length) return res.status(401).json({ ok: false, error: "کلاس پیدا نشد" });
  const studentResult = await pool.query(
    "SELECT * FROM students WHERE class_id = $1 AND TRIM(name) = $2",
    [classResult.rows[0].id, name]
  );
  if (!studentResult.rows.length) return res.status(401).json({ ok: false, error: "دانش‌آموز پیدا نشد" });
  const student = studentResult.rows[0];
  if (!(await bcrypt.compare(password, student.password))) {
    return res.status(401).json({ ok: false, error: "رمز اشتباه است" });
  }
  const token = signToken({
    id: student.id, role: "student", name: student.name, classId: student.class_id
  });
  res.json({
    ok: true, token,
    user: {
      id: student.id, name: student.name, classId: student.class_id,
      className, role: "student", mustChangePassword: student.must_change_password
    }
  });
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
  if (!['admin', 'student'].includes(payload.role)) {
    return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
  }

  const oldP = normalizePassword(req.body?.oldPassword);
  const newP = normalizePassword(req.body?.newPassword);
  if (!oldP || !newP || newP.length < 6) {
    return res.status(400).json({ ok: false, error: "رمز جدید باید حداقل ۶ کاراکتر باشد" });
  }
  const table = payload.role === "admin" ? "admins" : "students";
  const result = await pool.query(`SELECT password FROM ${table} WHERE id = $1`, [payload.id]);
  if (!result.rows.length) return res.status(404).json({ ok: false, error: payload.role === "admin" ? "مدیر پیدا نشد" : "دانش‌آموز پیدا نشد" });
  if (!(await bcrypt.compare(oldP, result.rows[0].password))) {
    return res.status(401).json({ ok: false, error: "رمز فعلی اشتباه است" });
  }
  const hashed = await bcrypt.hash(newP, 10);
  await pool.query(
    `UPDATE ${table} SET password = $1, password_encrypted = $2,
     must_change_password = false, password_last_changed = NOW() WHERE id = $3`,
    [hashed, encryptPassword(newP), payload.id]
  );
  if (payload.role === "admin") {
    await pool.query("UPDATE admins SET password_setup_completed=true WHERE id=$1", [payload.id]);
  }
  res.json({ ok: true, message: "رمز با موفقیت تغییر یافت" });
});

// ================== پنل مدیر ==================
app.get("/api/admin/teachers", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const result = await pool.query(`
    SELECT t.id, t.username, t.school_name, t.display_name, t.phone, t.is_active,
      t.must_change_password, t.created_at,
      (SELECT COUNT(*) FROM classes WHERE teacher_id = t.id) AS class_count
    FROM teachers t WHERE t.admin_id = $1 ORDER BY t.id DESC
  `, [req.user.id]);
  res.json({ ok: true, teachers: result.rows });
});

app.post("/api/admin/verify-view-password", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const adminPassword = normalizePassword(req.body?.adminPassword);
  const match = await verifyAccountPassword("admins", req.user.id, adminPassword);
  if (!match) return res.status(401).json({ ok: false, error: "رمز عبور مدیر اشتباه است" });
  res.json({ ok: true });
});

// دریافت رمز معلم با تأیید مجدد رمز مدیر
app.post("/api/admin/teachers/:id/password", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const adminPassword = normalizePassword(req.body?.adminPassword);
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
  const adminPassword = normalizePassword(req.body?.adminPassword);
  if (!(await verifyAccountPassword("admins", req.user.id, adminPassword))) {
    return res.status(401).json({ ok: false, error: "رمز عبور مدیر اشتباه است" });
  }
  const result = await pool.query(`
    SELECT s.password_encrypted
    FROM students s
    JOIN classes c ON c.id = s.class_id
    JOIN teachers t ON t.id = c.teacher_id
    WHERE s.id = $1 AND t.admin_id = $2
  `, [req.params.id, req.user.id]);
  if (!result.rows.length) return res.status(404).json({ ok: false, error: "دانش‌آموز پیدا نشد" });
  const password = decryptPassword(result.rows[0].password_encrypted);
  if (!password) {
    return res.status(409).json({ ok: false, error: "رمز قبلی قابل بازیابی نیست؛ رمز دانش‌آموز را بازنشانی کنید." });
  }
  res.json({ ok: true, password });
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

// بازنشانی رمز معلم توسط مدیر
app.post("/api/admin/teachers/:id/reset-password", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const adminPassword = normalizePassword(req.body?.adminPassword);
  if (!(await verifyAccountPassword("admins", req.user.id, adminPassword))) {
    return res.status(401).json({ ok: false, error: "رمز عبور مدیر اشتباه است" });
  }
  const newPassword = normalizePassword(req.body?.newPassword) || crypto.randomBytes(5).toString("hex").toUpperCase();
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
app.get("/api/teacher/classes", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query(`
    SELECT c.*, (SELECT COUNT(*) FROM students WHERE class_id = c.id) AS student_count
    FROM classes c WHERE teacher_id = $1 ORDER BY c.id DESC
  `, [req.user.id]);
  res.json({ ok: true, classes: result.rows });
});

app.post("/api/teacher/classes", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const name = escapeStr(req.body?.name);
  if (!name) return res.status(400).json({ ok: false, error: "نام کلاس الزامی است" });
  const result = await pool.query(
    "INSERT INTO classes (teacher_id, name, subject) VALUES ($1, $2, $3) RETURNING *",
    [req.user.id, name, escapeStr(req.body?.subject)]
  );
  res.json({ ok: true, class: result.rows[0] });
});

// دریافت و ویرایش اطلاعات یک کلاس؛ فقط مالک کلاس اجازه دسترسی دارد.
app.get("/api/teacher/classes/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query(
    `SELECT c.*, (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id)::int AS student_count
       FROM classes c WHERE c.id=$1 AND c.teacher_id=$2`,
    [req.params.id, req.user.id]
  );
  if (!result.rows.length) return res.status(404).json({ ok: false, error: "کلاس پیدا نشد" });
  res.json({ ok: true, class: result.rows[0] });
});

app.put("/api/teacher/classes/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const name = escapeStr(req.body?.name);
  if (!name) return res.status(400).json({ ok: false, error: "نام کلاس الزامی است" });
  const result = await pool.query(
    `UPDATE classes SET name=$1, subject=$2
      WHERE id=$3 AND teacher_id=$4 RETURNING *`,
    [name, escapeStr(req.body?.subject), req.params.id, req.user.id]
  );
  if (!result.rows.length) return res.status(404).json({ ok: false, error: "کلاس پیدا نشد" });
  res.json({ ok: true, class: result.rows[0] });
});

app.delete("/api/teacher/classes/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  await pool.query("DELETE FROM classes WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
  res.json({ ok: true });
});

app.get("/api/teacher/classes/:id/students", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  if (!(await verifyTeacherOwnsClass(req.user.id, req.params.id))) {
    return res.status(403).json({ ok: false, error: "دسترسی به این کلاس ندارید" });
  }
  const result = await pool.query(
    "SELECT id, name, must_change_password FROM students WHERE class_id = $1 ORDER BY name ASC",
    [req.params.id]
  );
  res.json({ ok: true, students: result.rows });
});

// مشاهده رمز دانش‌آموز توسط معلم همان کلاس با تأیید رمز معلم
app.post("/api/teacher/students/:id/password", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const teacherPassword = normalizePassword(req.body?.teacherPassword);
  if (!(await verifyAccountPassword("teachers", req.user.id, teacherPassword))) {
    return res.status(401).json({ ok: false, error: "رمز عبور معلم اشتباه است" });
  }
  const result = await pool.query(`
    SELECT s.password_encrypted
    FROM students s JOIN classes c ON c.id = s.class_id
    WHERE s.id = $1 AND c.teacher_id = $2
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
  let names = Array.isArray(req.body?.names) ? req.body.names : [req.body?.name];
  names = names.map(n => escapeStr(n)).filter(Boolean);
  if (!names.length) return res.status(400).json({ ok: false, error: "نام دانش‌آموز را وارد کنید" });

  const created = [];
  for (const name of names) {
    const tempPassword = crypto.randomBytes(4).toString("hex").toUpperCase();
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

app.post("/api/teacher/reset-student-password/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const tempPassword = crypto.randomBytes(4).toString("hex").toUpperCase();
  const hashed = await bcrypt.hash(tempPassword, 10);
  const encrypted = encryptPassword(tempPassword);
  const result = await pool.query(`
    UPDATE students s SET password = $1, password_encrypted = $2,
      must_change_password = true, password_last_changed = NOW()
    FROM classes c
    WHERE s.class_id = c.id AND s.id = $3 AND c.teacher_id = $4
    RETURNING s.id
  `, [hashed, encrypted, req.params.id, req.user.id]);
  if (!result.rows.length) return res.status(404).json({ ok: false, error: "دانش‌آموز پیدا نشد یا متعلق به کلاس شما نیست" });
  res.json({ ok: true, tempPassword });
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

// کارنامه ترمی؛ بازه دلخواه ماهانه را مستقیماً از دیتابیس می‌خواند.
app.get("/api/teacher/term-report", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  try {
    const startDate = String(req.query.startDate || "");
    const endDate = String(req.query.endDate || "");
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    const isRealDate = value => {
      if (!datePattern.test(value)) return false;
      const parsed = new Date(`${value}T12:00:00.000Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    };
    if (!isRealDate(startDate) || !isRealDate(endDate) || endDate < startDate) {
      return res.status(400).json({ ok: false, error: "بازه تاریخ معتبر نیست" });
    }
    const params = [req.user.id, startDate, endDate];
    let classFilter = "";
    if (req.query.classId) {
      const classId = Number(req.query.classId);
      if (!Number.isSafeInteger(classId) || classId < 1) {
        return res.status(400).json({ ok: false, error: "شناسه کلاس معتبر نیست" });
      }
      params.push(classId);
      classFilter = ` AND c.id=$${params.length}`;
    }
    const result = await pool.query(
      `SELECT c.id AS class_id,c.name AS class_name,c.subject,
              s.id AS student_id,s.name AS student_name,
              g.id AS grade_id,g.grade,g.date
         FROM classes c
         LEFT JOIN students s ON s.class_id=c.id
         LEFT JOIN grades g ON g.class_id=c.id AND g.student_id=s.id
              AND g.date >= $2 AND g.date <= $3
        WHERE c.teacher_id=$1${classFilter}
        ORDER BY c.name,s.name,g.date,g.id`, params
    );
    const classes = new Map();
    for (const row of result.rows) {
      if (!classes.has(row.class_id)) {
        classes.set(row.class_id, { id: row.class_id, name: row.class_name, subject: row.subject, students: new Map() });
      }
      if (row.student_id !== null) {
        const cls = classes.get(row.class_id);
        if (!cls.students.has(row.student_id)) {
          cls.students.set(row.student_id, { id: row.student_id, name: row.student_name, grades: [] });
        }
        if (row.grade_id !== null) cls.students.get(row.student_id).grades.push({ id: row.grade_id, grade: Number(row.grade), date: row.date });
      }
    }
    const output = [...classes.values()].map(cls => {
      const students = [...cls.students.values()].map(student => {
        const values = student.grades.map(item => Number(item.grade)).filter(Number.isFinite);
        const average = values.length ? Number((values.reduce((a,b)=>a+b,0)/values.length).toFixed(2)) : null;
        return { ...student, average, gradeCount: values.length, result: average === null ? "بدون نمره" : average >= 10 ? "قبول" : "نیازمند تلاش بیشتر" };
      });
      return { ...cls, students, studentCount: students.length, gradeCount: students.reduce((sum, student)=>sum+student.gradeCount,0) };
    });
    res.json({ ok: true, startDate, endDate, classes: output });
  } catch (error) {
    console.error("Teacher term report error:", error);
    res.status(500).json({ ok: false, error: "تهیه کارنامه ترمی با خطا روبه‌رو شد" });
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

// پنل دانش‌آموز
app.get("/api/student/grades", authMiddleware("student"), async (req, res) => {
  const result = await pool.query("SELECT * FROM grades WHERE student_id = $1 ORDER BY date DESC", [req.user.id]);
  res.json({ ok: true, grades: result.rows });
});
app.get("/api/student/attendance", authMiddleware("student"), async (req, res) => {
  const result = await pool.query("SELECT * FROM attendance WHERE student_id = $1 ORDER BY date DESC", [req.user.id]);
  res.json({ ok: true, attendance: result.rows });
});
app.get("/api/student/assignments", authMiddleware("student"), async (req, res) => {
  const classResult = await pool.query("SELECT name FROM classes WHERE id = $1", [req.user.classId]);
  if (!classResult.rows.length) return res.json({ ok: true, assignments: [] });
  const result = await pool.query(
    `SELECT a.*, t.username AS teacher_name
     FROM assignments a JOIN teachers t ON a.teacher_id = t.id
     WHERE a.class_name = $1 ORDER BY a.created_at DESC`,
    [classResult.rows[0].name]
  );
  res.json({ ok: true, assignments: result.rows });
});
app.get("/api/student/events", authMiddleware("student"), async (req, res) => {
  const classResult = await pool.query("SELECT name FROM classes WHERE id = $1", [req.user.classId]);
  if (!classResult.rows.length) return res.json({ ok: true, events: [] });
  const result = await pool.query(
    `SELECT e.*, t.username AS teacher_name
     FROM events e JOIN teachers t ON e.teacher_id = t.id
     WHERE e.class_name = $1 OR e.class_name = '' ORDER BY e.date DESC`,
    [classResult.rows[0].name]
  );
  res.json({ ok: true, events: result.rows });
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
