// server.js — بک‌اند سامانه هوشمند مدیریت مدرسه
import express from "express";
import cors from "cors";
import pg from "pg";
import "dotenv/config";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "crypto";

const { Pool } = pg;

const app = express();
const PORT = process.env.PORT || 3000;
const SUPABASE_DB_URL = process.env.SUPABASE_DB_URL;
const JWT_SECRET = process.env.JWT_SECRET;
const OWNER_SECRET = process.env.OWNER_SECRET || "saleh1403";

if (!SUPABASE_DB_URL) { console.error("❌ SUPABASE_DB_URL تنظیم نشده است"); process.exit(1); }
if (!JWT_SECRET) { console.error("❌ JWT_SECRET تنظیم نشده است"); process.exit(1); }

const pool = new Pool({
  connectionString: SUPABASE_DB_URL,
  ssl: { rejectUnauthorized: false },
});

pool.connect()
  .then(() => console.log("✅ Connected to Supabase (PostgreSQL)"))
  .catch((err) => console.error("❌ Supabase Connection Error:", err));

// ================== ساخت جدول‌ها ==================
const initDB = async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS admins (
        id SERIAL PRIMARY KEY,
        username VARCHAR(255) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        school_name VARCHAR(255) NOT NULL,
        subscription_code VARCHAR(255) UNIQUE,
        subscription_active BOOLEAN DEFAULT true,
        subscription_expires_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS teachers (
        id SERIAL PRIMARY KEY,
        admin_id INT REFERENCES admins(id) ON DELETE CASCADE,
        username VARCHAR(255) NOT NULL UNIQUE,
        password VARCHAR(255) NOT NULL,
        school_name VARCHAR(255),
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS classes (
        id SERIAL PRIMARY KEY,
        teacher_id INT REFERENCES teachers(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL,
        subject VARCHAR(255),
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS students (
        id SERIAL PRIMARY KEY,
        class_id INT REFERENCES classes(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL,
        password VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS grades (
        id SERIAL PRIMARY KEY,
        class_id INT REFERENCES classes(id) ON DELETE CASCADE,
        student_id INT REFERENCES students(id) ON DELETE CASCADE,
        student_name VARCHAR(255),
        grade NUMERIC(4,2) NOT NULL,
        date VARCHAR(20),
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS attendance (
        id SERIAL PRIMARY KEY,
        class_id INT REFERENCES classes(id) ON DELETE CASCADE,
        student_id INT REFERENCES students(id) ON DELETE CASCADE,
        date VARCHAR(20) NOT NULL,
        status VARCHAR(20) NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(student_id, date)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS scores (
        id SERIAL PRIMARY KEY,
        class_id INT REFERENCES classes(id) ON DELETE CASCADE,
        student_id INT REFERENCES students(id) ON DELETE CASCADE,
        date VARCHAR(20) NOT NULL,
        score INT DEFAULT 0,
        UNIQUE(student_id, date)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS assignments (
        id SERIAL PRIMARY KEY,
        teacher_id INT REFERENCES teachers(id) ON DELETE CASCADE,
        class_name VARCHAR(255),
        title VARCHAR(255) NOT NULL,
        description TEXT,
        due_date VARCHAR(20),
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS events (
        id SERIAL PRIMARY KEY,
        teacher_id INT REFERENCES teachers(id) ON DELETE CASCADE,
        class_name VARCHAR(255),
        title VARCHAR(255) NOT NULL,
        description TEXT,
        date VARCHAR(20),
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    // ستون‌های جدید
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS admin_id INT REFERENCES admins(id) ON DELETE CASCADE;`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS password_plain VARCHAR(255);`);
    await pool.query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS password_plain VARCHAR(255);`);

    console.log("✅ Tables ready");
  } catch (e) {
    console.error("❌ Error creating tables:", e);
  }
};
initDB();

// ================== چک خودکار اشتراک منقضی‌شده ==================
async function checkExpiredSubscriptions() {
  try {
    const result = await pool.query(
      `UPDATE admins
       SET subscription_active = false
       WHERE subscription_expires_at IS NOT NULL
         AND subscription_expires_at < NOW()
         AND subscription_active = true
       RETURNING id, username`
    );
    if (result.rows.length > 0) {
      console.log(`⏰ ${result.rows.length} اشتراک منقضی شد:`, result.rows.map(r => r.username));
    }
  } catch (e) {
    console.error("❌ Error checking expired subscriptions:", e);
  }
}
setInterval(checkExpiredSubscriptions, 6 * 60 * 60 * 1000);
checkExpiredSubscriptions();

// ================== Middlewares ==================
app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "10mb" }));

app.use((req, _res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});

// ================== ابزارها ==================
function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "30d" });
}
function verifyToken(token) {
  try { return jwt.verify(token, JWT_SECRET); } catch { return null; }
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

// ================== نرمال‌سازی ورودی‌ها ==================
const escapeStr = (s) => {
  return String(s || "")
    .trim()
    .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
    .replace(/\s+/g, " ");
};

const normalizeUsername = (s) => {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
};

const normalizePassword = (s) => {
  return String(s || "")
    .trim()
    .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
};

function safeCompare(a, b) {
  const aBuf = Buffer.from(String(a));
  const bBuf = Buffer.from(String(b));
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

// ================== Health ==================
app.get("/health", (_req, res) =>
  res.json({ ok: true, status: "Live", time: new Date().toISOString() })
);

// ================== تأیید رمز مالک ==================
app.post("/api/verify-owner", async (req, res) => {
  try {
    const ownerSecret = escapeStr(req.body?.ownerSecret);
    if (!ownerSecret) return res.status(400).json({ ok: false, error: "رمز مالک را وارد کنید" });
    if (!safeCompare(ownerSecret, OWNER_SECRET)) {
      return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
    }
    res.json({ ok: true, message: "رمز صحیح است" });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== لیست مدیران ==================
app.post("/api/owner/admins", async (req, res) => {
  try {
    const ownerSecret = escapeStr(req.body?.ownerSecret);
    if (!safeCompare(ownerSecret, OWNER_SECRET)) {
      return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
    }
    const result = await pool.query(
      `SELECT id, username, school_name, subscription_code,
              subscription_active, subscription_expires_at, created_at,
              (SELECT COUNT(*) FROM teachers WHERE admin_id = admins.id) as teacher_count
       FROM admins ORDER BY id DESC`
    );
    res.json({ ok: true, admins: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== حذف مدیر ==================
app.post("/api/owner/delete-admin", async (req, res) => {
  try {
    const ownerSecret = escapeStr(req.body?.ownerSecret);
    if (!safeCompare(ownerSecret, OWNER_SECRET)) {
      return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
    }
    const adminId = parseInt(req.body?.adminId);
    if (!adminId) return res.status(400).json({ ok: false, error: "شناسه مدیر نامعتبر" });

    const result = await pool.query("DELETE FROM admins WHERE id = $1 RETURNING id, username", [adminId]);
    if (result.rows.length === 0) return res.status(404).json({ ok: false, error: "مدیر پیدا نشد" });
    res.json({ ok: true, deleted: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== تمدید مدیر ==================
app.post("/api/owner/renew-admin", async (req, res) => {
  try {
    const ownerSecret = escapeStr(req.body?.ownerSecret);
    if (!safeCompare(ownerSecret, OWNER_SECRET)) {
      return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
    }
    const adminId = parseInt(req.body?.adminId);
    if (!adminId) return res.status(400).json({ ok: false, error: "شناسه مدیر نامعتبر" });

    const result = await pool.query(
      `UPDATE admins
       SET subscription_active = true,
           subscription_expires_at = NOW() + INTERVAL '1 year'
       WHERE id = $1
       RETURNING id, username, subscription_expires_at`,
      [adminId]
    );
    if (result.rows.length === 0) return res.status(404).json({ ok: false, error: "مدیر پیدا نشد" });
    res.json({ ok: true, admin: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== ساخت مدیر ==================
app.post("/api/setup/admin", async (req, res) => {
  try {
    const ownerSecret = escapeStr(req.body?.ownerSecret);
    if (!safeCompare(ownerSecret, OWNER_SECRET)) {
      return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
    }

    const username = normalizeUsername(req.body?.username);
    const password = escapeStr(req.body?.password);
    const schoolName = escapeStr(req.body?.schoolName);

    if (!username || !password || !schoolName) {
      return res.status(400).json({ ok: false, error: "همه فیلدها الزامی است" });
    }

    const exists = await pool.query("SELECT id FROM admins WHERE username = $1", [username]);
    if (exists.rows.length > 0) {
      return res.status(409).json({ ok: false, error: "این نام کاربری قبلاً استفاده شده" });
    }

    const hashed = await bcrypt.hash(password, 10);
    const subCode = "MAD-" + crypto.randomBytes(3).toString("hex").toUpperCase();

    const result = await pool.query(
      `INSERT INTO admins (username, password, school_name, subscription_code, subscription_active, subscription_expires_at)
       VALUES ($1, $2, $3, $4, true, NOW() + INTERVAL '1 year')
       RETURNING id, username, school_name, subscription_code, subscription_expires_at`,
      [username, hashed, schoolName, subCode]
    );

    const admin = result.rows[0];
    res.json({
      ok: true,
      admin: {
        id: admin.id,
        username: admin.username,
        schoolName: admin.school_name,
        subscriptionCode: admin.subscription_code,
        subscriptionExpiresAt: admin.subscription_expires_at,
      },
    });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== ورود ==================
app.post("/api/login/admin", async (req, res) => {
  try {
    const username = normalizeUsername(req.body?.username);
    const password = normalizePassword(req.body?.password);

    const result = await pool.query("SELECT * FROM admins WHERE username = $1", [username]);
    if (result.rows.length === 0) {
      return res.status(401).json({ ok: false, error: "نام کاربری یا رمز اشتباه" });
    }

    const admin = result.rows[0];
    const match = await bcrypt.compare(password, admin.password);
    if (!match) {
      return res.status(401).json({ ok: false, error: "نام کاربری یا رمز اشتباه" });
    }

    if (!admin.subscription_active) {
      return res.status(403).json({ ok: false, error: "اشتراک مدرسه فعال نیست. لطفاً با پشتیبانی تماس بگیرید." });
    }
    if (admin.subscription_expires_at && new Date(admin.subscription_expires_at) < new Date()) {
      return res.status(403).json({ ok: false, error: "اشتراک مدرسه منقضی شده است. لطفاً تمدید کنید." });
    }

    const token = signToken({ id: admin.id, role: "admin", username: admin.username });
    res.json({
      ok: true,
      token,
      user: { id: admin.id, username: admin.username, schoolName: admin.school_name, role: "admin" },
    });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.post("/api/login/teacher", async (req, res) => {
  try {
    const username = normalizeUsername(req.body?.username);
    const password = normalizePassword(req.body?.password);

    const result = await pool.query("SELECT * FROM teachers WHERE username = $1", [username]);
    if (result.rows.length === 0) {
      return res.status(401).json({ ok: false, error: "نام کاربری یا رمز اشتباه" });
    }

    const teacher = result.rows[0];
    const match = await bcrypt.compare(password, teacher.password);
    if (!match) {
      return res.status(401).json({ ok: false, error: "نام کاربری یا رمز اشتباه" });
    }

    if (teacher.admin_id) {
      const adminCheck = await pool.query(
        "SELECT subscription_active, subscription_expires_at FROM admins WHERE id = $1",
        [teacher.admin_id]
      );
      if (adminCheck.rows.length > 0) {
        const a = adminCheck.rows[0];
        if (!a.subscription_active) {
          return res.status(403).json({ ok: false, error: "اشتراک مدرسه فعال نیست" });
        }
        if (a.subscription_expires_at && new Date(a.subscription_expires_at) < new Date()) {
          return res.status(403).json({ ok: false, error: "اشتراک مدرسه منقضی شده است" });
        }
      }
    }

    const token = signToken({ id: teacher.id, role: "teacher", username: teacher.username });
    res.json({
      ok: true,
      token,
      user: { id: teacher.id, username: teacher.username, schoolName: teacher.school_name, role: "teacher" },
    });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.post("/api/login/student", async (req, res) => {
  try {
    const className = escapeStr(req.body?.className);
    const name = escapeStr(req.body?.name);
    const password = normalizePassword(req.body?.password);

    const classResult = await pool.query(
      "SELECT id FROM classes WHERE TRIM(name) = $1",
      [className]
    );
    if (classResult.rows.length === 0) {
      return res.status(401).json({ ok: false, error: "کلاس پیدا نشد" });
    }

    const classId = classResult.rows[0].id;

    const studentResult = await pool.query(
      "SELECT * FROM students WHERE class_id = $1 AND TRIM(name) = $2",
      [classId, name]
    );
    if (studentResult.rows.length === 0) {
      return res.status(401).json({ ok: false, error: "دانش‌آموز پیدا نشد" });
    }

    const student = studentResult.rows[0];
    const match = await bcrypt.compare(password, student.password);
    if (!match) {
      return res.status(401).json({ ok: false, error: "رمز اشتباه است" });
    }

    const token = signToken({
      id: student.id,
      role: "student",
      name: student.name,
      classId: student.class_id,
    });
    res.json({
      ok: true,
      token,
      user: { id: student.id, name: student.name, classId: student.class_id, className, role: "student" },
    });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== مدیر: مدیریت معلم‌ها ==================
app.get("/api/admin/teachers", authMiddleware("admin"), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT t.id, t.username, t.school_name, t.password_plain, t.created_at,
        (SELECT COUNT(*) FROM classes WHERE teacher_id = t.id) as class_count
       FROM teachers t WHERE t.admin_id = $1 ORDER BY t.id DESC`,
      [req.user.id]
    );
    res.json({ ok: true, teachers: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.post("/api/admin/teachers", authMiddleware("admin"), async (req, res) => {
  try {
    const username = normalizeUsername(req.body?.username);
    const password = escapeStr(req.body?.password);
    const schoolName = escapeStr(req.body?.schoolName);

    if (!username || !password) {
      return res.status(400).json({ ok: false, error: "نام کاربری و رمز الزامی است" });
    }

    const exists = await pool.query("SELECT id FROM teachers WHERE username = $1", [username]);
    if (exists.rows.length > 0) {
      return res.status(409).json({ ok: false, error: "این نام کاربری قبلاً استفاده شده" });
    }

    const hashed = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO teachers (admin_id, username, password, school_name, password_plain)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, username, school_name, password_plain`,
      [req.user.id, username, hashed, schoolName, password]
    );

    res.json({ ok: true, teacher: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.delete("/api/admin/teachers/:id", authMiddleware("admin"), async (req, res) => {
  try {
    const check = await pool.query(
      "SELECT id FROM teachers WHERE id = $1 AND admin_id = $2",
      [req.params.id, req.user.id]
    );
    if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    await pool.query("DELETE FROM teachers WHERE id = $1", [req.params.id]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== مدیر: گزارش ==================
app.get("/api/admin/report", authMiddleware("admin"), async (req, res) => {
  try {
    const teachers = await pool.query(
      `SELECT t.id, t.username, c.id as class_id, c.name as class_name, c.subject,
        (SELECT COUNT(*) FROM students WHERE class_id = c.id) as student_count,
        (SELECT AVG(grade) FROM grades WHERE class_id = c.id) as avg_grade,
        (SELECT COUNT(*) FROM attendance WHERE class_id = c.id AND status = 'present') as presents,
        (SELECT COUNT(*) FROM attendance WHERE class_id = c.id AND status = 'absent') as absents
       FROM teachers t
       LEFT JOIN classes c ON c.teacher_id = t.id
       WHERE t.admin_id = $1
       ORDER BY t.id DESC, c.id DESC`,
      [req.user.id]
    );
    res.json({ ok: true, rows: teachers.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== معلم: کلاس‌ها ==================
app.get("/api/teacher/classes", authMiddleware("teacher"), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT c.*, 
        (SELECT COUNT(*) FROM students WHERE class_id = c.id) as student_count
       FROM classes c WHERE teacher_id = $1 ORDER BY c.id DESC`,
      [req.user.id]
    );
    res.json({ ok: true, classes: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.post("/api/teacher/classes", authMiddleware("teacher"), async (req, res) => {
  try {
    const name = escapeStr(req.body?.name);
    const subject = escapeStr(req.body?.subject);
    if (!name) return res.status(400).json({ ok: false, error: "نام کلاس الزامی است" });
    const result = await pool.query(
      `INSERT INTO classes (teacher_id, name, subject) VALUES ($1, $2, $3) RETURNING *`,
      [req.user.id, name, subject]
    );
    res.json({ ok: true, class: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.delete("/api/teacher/classes/:id", authMiddleware("teacher"), async (req, res) => {
  try {
    const check = await pool.query("SELECT id FROM classes WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
    if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    await pool.query("DELETE FROM classes WHERE id = $1", [req.params.id]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== معلم: دانش‌آموزان ==================
app.get("/api/teacher/classes/:id/students", authMiddleware("teacher"), async (req, res) => {
  try {
    const check = await pool.query("SELECT id FROM classes WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
    if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    const result = await pool.query(
      "SELECT id, name, password_plain, created_at FROM students WHERE class_id = $1 ORDER BY name ASC",
      [req.params.id]
    );
    res.json({ ok: true, students: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.post("/api/teacher/classes/:id/students", authMiddleware("teacher"), async (req, res) => {
  try {
    const check = await pool.query("SELECT id FROM classes WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
    if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });

    let names = [];
    if (Array.isArray(req.body?.names)) {
      names = req.body.names.map(n => escapeStr(n)).filter(n => n);
    } else if (req.body?.name) {
      names = [escapeStr(req.body.name)];
    }

    if (names.length === 0) {
      return res.status(400).json({ ok: false, error: "حداقل یک نام دانش‌آموز الزامی است" });
    }

    const created = [];
    for (const name of names) {
      const exists = await pool.query(
        "SELECT id FROM students WHERE class_id = $1 AND name = $2",
        [req.params.id, name]
      );
      if (exists.rows.length > 0) continue;

      const plainPassword = String(Math.floor(100000 + Math.random() * 900000));
      const hashed = await bcrypt.hash(plainPassword, 10);

      const result = await pool.query(
        `INSERT INTO students (class_id, name, password, password_plain)
         VALUES ($1, $2, $3, $4) RETURNING id, name, password_plain`,
        [req.params.id, name, hashed, plainPassword]
      );
      created.push(result.rows[0]);
    }

    res.json({ ok: true, created });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.delete("/api/teacher/students/:id", authMiddleware("teacher"), async (req, res) => {
  try {
    const check = await pool.query(
      `SELECT s.id FROM students s JOIN classes c ON s.class_id = c.id
       WHERE s.id = $1 AND c.teacher_id = $2`, [req.params.id, req.user.id]
    );
    if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    await pool.query("DELETE FROM students WHERE id = $1", [req.params.id]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== معلم: نمرات ==================
app.get("/api/teacher/classes/:id/grades", authMiddleware("teacher"), async (req, res) => {
  try {
    const check = await pool.query("SELECT id FROM classes WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
    if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    const result = await pool.query("SELECT * FROM grades WHERE class_id = $1 ORDER BY id DESC", [req.params.id]);
    res.json({ ok: true, grades: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.post("/api/teacher/classes/:id/grades", authMiddleware("teacher"), async (req, res) => {
  try {
    const check = await pool.query("SELECT id FROM classes WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
    if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    const studentId = parseInt(req.body?.studentId);
    const grade = parseFloat(req.body?.grade);
    const date = escapeStr(req.body?.date) || new Date().toISOString().split("T")[0];
    if (!studentId || isNaN(grade) || grade < 0 || grade > 20) return res.status(400).json({ ok: false, error: "اطلاعات نامعتبر" });
    const studentCheck = await pool.query("SELECT name FROM students WHERE id = $1 AND class_id = $2", [studentId, req.params.id]);
    if (studentCheck.rows.length === 0) return res.status(404).json({ ok: false, error: "دانش‌آموز پیدا نشد" });
    const result = await pool.query(
      `INSERT INTO grades (class_id, student_id, student_name, grade, date) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [req.params.id, studentId, studentCheck.rows[0].name, grade, date]
    );
    res.json({ ok: true, grade: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.delete("/api/teacher/grades/:id", authMiddleware("teacher"), async (req, res) => {
  try {
    const check = await pool.query(
      `SELECT g.id FROM grades g JOIN classes c ON g.class_id = c.id
       WHERE g.id = $1 AND c.teacher_id = $2`, [req.params.id, req.user.id]
    );
    if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    await pool.query("DELETE FROM grades WHERE id = $1", [req.params.id]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== معلم: حضور و غیاب ==================
app.get("/api/teacher/classes/:id/attendance", authMiddleware("teacher"), async (req, res) => {
  try {
    const check = await pool.query("SELECT id FROM classes WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
    if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    const date = escapeStr(req.query.date);
    let query = "SELECT * FROM attendance WHERE class_id = $1";
    const params = [req.params.id];
    if (date) { query += " AND date = $2"; params.push(date); }
    query += " ORDER BY date DESC, student_id ASC";
    const result = await pool.query(query, params);
    res.json({ ok: true, attendance: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.post("/api/teacher/classes/:id/attendance", authMiddleware("teacher"), async (req, res) => {
  try {
    const check = await pool.query("SELECT id FROM classes WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
    if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    const studentId = parseInt(req.body?.studentId);
    const date = escapeStr(req.body?.date);
    const status = escapeStr(req.body?.status);
    if (!studentId || !date || !["present", "absent", "excused", "empty"].includes(status)) {
      return res.status(400).json({ ok: false, error: "اطلاعات نامعتبر" });
    }
    if (status === "empty") {
      await pool.query("DELETE FROM attendance WHERE student_id = $1 AND date = $2", [studentId, date]);
      return res.json({ ok: true, deleted: true });
    }
    const result = await pool.query(
      `INSERT INTO attendance (class_id, student_id, date, status)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (student_id, date) DO UPDATE SET status = $4 RETURNING *`,
      [req.params.id, studentId, date, status]
    );
    res.json({ ok: true, attendance: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== معلم: امتیازات ==================
app.get("/api/teacher/classes/:id/scores", authMiddleware("teacher"), async (req, res) => {
  try {
    const check = await pool.query("SELECT id FROM classes WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
    if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    const result = await pool.query("SELECT * FROM scores WHERE class_id = $1 ORDER BY date DESC", [req.params.id]);
    res.json({ ok: true, scores: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.post("/api/teacher/classes/:id/scores", authMiddleware("teacher"), async (req, res) => {
  try {
    const check = await pool.query("SELECT id FROM classes WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
    if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    const studentId = parseInt(req.body?.studentId);
    const date = escapeStr(req.body?.date);
    const change = parseInt(req.body?.change) || 0;
    if (!studentId || !date || change === 0) return res.status(400).json({ ok: false, error: "اطلاعات نامعتبر" });
    const result = await pool.query(
      `INSERT INTO scores (class_id, student_id, date, score) VALUES ($1, $2, $3, $4)
       ON CONFLICT (student_id, date) DO UPDATE SET score = scores.score + $4 RETURNING *`,
      [req.params.id, studentId, date, change]
    );
    res.json({ ok: true, score: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== معلم: تکالیف ==================
app.get("/api/teacher/assignments", authMiddleware("teacher"), async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM assignments WHERE teacher_id = $1 ORDER BY created_at DESC", [req.user.id]);
    res.json({ ok: true, assignments: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.post("/api/teacher/assignments", authMiddleware("teacher"), async (req, res) => {
  try {
    const title = escapeStr(req.body?.title);
    const className = escapeStr(req.body?.className);
    const dueDate = escapeStr(req.body?.dueDate);
    const description = escapeStr(req.body?.description);
    if (!title || !className || !dueDate) return res.status(400).json({ ok: false, error: "عنوان، کلاس و تاریخ الزامی است" });
    const result = await pool.query(
      `INSERT INTO assignments (teacher_id, class_name, title, description, due_date) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [req.user.id, className, title, description, dueDate]
    );
    res.json({ ok: true, assignment: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.delete("/api/teacher/assignments/:id", authMiddleware("teacher"), async (req, res) => {
  try {
    await pool.query("DELETE FROM assignments WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== معلم: رویدادها ==================
app.get("/api/teacher/events", authMiddleware("teacher"), async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM events WHERE teacher_id = $1 ORDER BY date DESC", [req.user.id]);
    res.json({ ok: true, events: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.post("/api/teacher/events", authMiddleware("teacher"), async (req, res) => {
  try {
    const title = escapeStr(req.body?.title);
    const className = escapeStr(req.body?.className);
    const date = escapeStr(req.body?.date);
    const description = escapeStr(req.body?.description);
    if (!title || !date) return res.status(400).json({ ok: false, error: "عنوان و تاریخ الزامی است" });
    const result = await pool.query(
      `INSERT INTO events (teacher_id, class_name, title, description, date) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [req.user.id, className, title, description, date]
    );
    res.json({ ok: true, event: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.delete("/api/teacher/events/:id", authMiddleware("teacher"), async (req, res) => {
  try {
    await pool.query("DELETE FROM events WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== دانش‌آموز ==================
app.get("/api/student/grades", authMiddleware("student"), async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM grades WHERE student_id = $1 ORDER BY date DESC", [req.user.id]);
    res.json({ ok: true, grades: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.get("/api/student/attendance", authMiddleware("student"), async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM attendance WHERE student_id = $1 ORDER BY date DESC", [req.user.id]);
    res.json({ ok: true, attendance: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.get("/api/student/scores", authMiddleware("student"), async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM scores WHERE student_id = $1 ORDER BY date DESC", [req.user.id]);
    res.json({ ok: true, scores: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.get("/api/student/assignments", authMiddleware("student"), async (req, res) => {
  try {
    const classResult = await pool.query("SELECT name FROM classes WHERE id = $1", [req.user.classId]);
    if (classResult.rows.length === 0) return res.json({ ok: true, assignments: [] });
    const className = classResult.rows[0].name;
    const result = await pool.query(
      `SELECT a.*, t.username as teacher_name FROM assignments a
       JOIN teachers t ON a.teacher_id = t.id
       WHERE a.class_name = $1 ORDER BY a.created_at DESC`, [className]
    );
    res.json({ ok: true, assignments: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

app.get("/api/student/events", authMiddleware("student"), async (req, res) => {
  try {
    const classResult = await pool.query("SELECT name FROM classes WHERE id = $1", [req.user.classId]);
    if (classResult.rows.length === 0) return res.json({ ok: true, events: [] });
    const className = classResult.rows[0].name;
    const result = await pool.query(
      `SELECT e.*, t.username as teacher_name FROM events e
       JOIN teachers t ON e.teacher_id = t.id
       WHERE e.class_name = $1 OR e.class_name = '' ORDER BY e.date DESC`, [className]
    );
    res.json({ ok: true, events: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ ok: false, error: "خطای سرور" }); }
});

// ================== 404 Handler ==================
app.use((req, res) => {
  res.status(404).json({ ok: false, error: "مسیر پیدا نشد", path: req.path });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`✅ Server is running on port ${PORT}`);
});
