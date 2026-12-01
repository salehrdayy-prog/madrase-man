// server.js — بک‌اند سامانه هوشمند مدیریت مدرسه (نسخه امن و پیشرفته)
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

if (!SUPABASE_DB_URL || !JWT_SECRET) {
  console.error("❌ متغیرهای محیطی تنظیم نشده‌اند");
  process.exit(1);
}

const pool = new Pool({
  connectionString: SUPABASE_DB_URL,
  ssl: { rejectUnauthorized: false },
});

pool.connect()
  .then(() => console.log("✅ Connected to Supabase (PostgreSQL)"))
  .catch((err) => console.error("❌ Supabase Connection Error:", err));

// ================== ساخت و مهاجرت جدول‌ها ==================
const initDB = async () => {
  try {
    // ۱. ساخت جداول اولیه (اگر وجود ندارند)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS admins (
        id SERIAL PRIMARY KEY, username VARCHAR(255) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL, school_name VARCHAR(255) NOT NULL,
        subscription_code VARCHAR(255) UNIQUE, subscription_active BOOLEAN DEFAULT true,
        subscription_expires_at TIMESTAMP, created_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS teachers (
        id SERIAL PRIMARY KEY, admin_id INT REFERENCES admins(id) ON DELETE CASCADE,
        username VARCHAR(255) NOT NULL, password VARCHAR(255) NOT NULL,
        school_name VARCHAR(255), created_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS classes (
        id SERIAL PRIMARY KEY, teacher_id INT REFERENCES teachers(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL, subject VARCHAR(255), created_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS students (
        id SERIAL PRIMARY KEY, class_id INT REFERENCES classes(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL, password VARCHAR(255) NOT NULL, created_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS grades (
        id SERIAL PRIMARY KEY, class_id INT REFERENCES classes(id) ON DELETE CASCADE,
        student_id INT REFERENCES students(id) ON DELETE CASCADE, student_name VARCHAR(255),
        grade NUMERIC(4,2) NOT NULL, date VARCHAR(20), created_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS attendance (
        id SERIAL PRIMARY KEY, class_id INT REFERENCES classes(id) ON DELETE CASCADE,
        student_id INT REFERENCES students(id) ON DELETE CASCADE, date VARCHAR(20) NOT NULL,
        status VARCHAR(20) NOT NULL, created_at TIMESTAMP DEFAULT NOW(), UNIQUE(student_id, date)
      );
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS assignments (
        id SERIAL PRIMARY KEY, teacher_id INT REFERENCES teachers(id) ON DELETE CASCADE,
        class_name VARCHAR(255), title VARCHAR(255) NOT NULL, description TEXT,
        due_date VARCHAR(20), created_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS events (
        id SERIAL PRIMARY KEY, teacher_id INT REFERENCES teachers(id) ON DELETE CASCADE,
        class_name VARCHAR(255), title VARCHAR(255) NOT NULL, description TEXT,
        date VARCHAR(20), created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    // ۲. اضافه کردن ستون‌های جدید امنیتی و اشتراک
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS admin_id INT REFERENCES admins(id) ON DELETE CASCADE;`);
    
    // ستون‌های مربوط به تغییر رمز
    await pool.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE;`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE;`);
    await pool.query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE;`);
    
    // ستون زمان آخرین تغییر رمز
    await pool.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS password_last_changed TIMESTAMP;`);
    await pool.query(`ALTER TABLE teachers ADD COLUMN IF NOT EXISTS password_last_changed TIMESTAMP;`);
    await pool.query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS password_last_changed TIMESTAMP;`);

    // ۳. مهاجرت امن رمزها (حذف password_plain)
    try {
        // اگر ستون password_plain وجود دارد، رمزهای خام را هش می‌کنیم تا کاربران قفل نشوند
        await pool.query(`
            DO $$ 
            BEGIN 
                IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='admins' AND column_name='password_plain') THEN
                    UPDATE admins SET password = crypt(password_plain, gen_salt('bf')) WHERE password IS NULL AND password_plain IS NOT NULL;
                    ALTER TABLE admins DROP COLUMN password_plain;
                END IF;
            END $$;
        `);
        await pool.query(`
            DO $$ 
            BEGIN 
                IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='teachers' AND column_name='password_plain') THEN
                    UPDATE teachers SET password = crypt(password_plain, gen_salt('bf')) WHERE password IS NULL AND password_plain IS NOT NULL;
                    ALTER TABLE teachers DROP COLUMN password_plain;
                END IF;
            END $$;
        `);
        await pool.query(`
            DO $$ 
            BEGIN 
                IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='students' AND column_name='password_plain') THEN
                    UPDATE students SET password = crypt(password_plain, gen_salt('bf')) WHERE password IS NULL AND password_plain IS NOT NULL;
                    ALTER TABLE students DROP COLUMN password_plain;
                END IF;
            END $$;
        `);
        console.log("✅ Password migration successful. 'password_plain' dropped.");
    } catch (e) {
        console.log("⚠️ Migration note:", e.message);
    }

    // ۴. اصلاح محدودیت یوزرنیم معلم‌ها (ترکیب مدرسه + نام کاربری)
    try {
      await pool.query(`ALTER TABLE teachers DROP CONSTRAINT IF EXISTS teachers_username_key;`);
      await pool.query(`ALTER TABLE teachers ADD CONSTRAINT teachers_admin_username_unique UNIQUE(admin_id, username);`);
    } catch (e) { console.log("⚠️ Constraint update skipped"); }

    console.log("✅ Tables & Migrations ready");
  } catch (e) {
    console.error("❌ Error in initDB:", e);
  }
};
initDB();

// ================== ابزارهای کمکی ==================
function signToken(payload) { return jwt.sign(payload, JWT_SECRET, { expiresIn: "30d" }); }
function verifyToken(token) { try { return jwt.verify(token, JWT_SECRET); } catch { return null; } }

const escapeStr = (s) => String(s || "").trim().replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/\s+/g, " ");
const normalizeUsername = (s) => String(s || "").trim().toLowerCase().replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
const normalizePassword = (s) => String(s || "").trim();

function safeCompare(a, b) {
  const aBuf = Buffer.from(String(a)); const bBuf = Buffer.from(String(b));
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

// تولید رمز تصادفی ۸ کاراکتری
function generateTempPassword() {
  return crypto.randomBytes(4).toString('hex').toUpperCase(); // مثال: A1B2C3D4
}

// ================== Middlewares ==================
app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "10mb" }));

// میدل‌ور بررسی اشتراک مدیر
async function checkAdminSubscription(req, res, next) {
  try {
    const result = await pool.query("SELECT subscription_active, subscription_expires_at FROM admins WHERE id = $1", [req.user.id]);
    if (result.rows.length === 0) return res.status(404).json({ ok: false, error: "مدیر پیدا نشد" });
    
    const admin = result.rows[0];
    const isExpired = !admin.subscription_active || (admin.subscription_expires_at && new Date(admin.subscription_expires_at) < new Date());
    
    if (isExpired) {
      return res.status(403).json({ 
        ok: false, 
        error: "SUBSCRIPTION_EXPIRED",
        message: "مدیر گرامی، اشتراک سالانه مدرسه شما به پایان رسیده است. برای تمدید اشتراک و فعال‌سازی مجدد پنل مدیریت و معلمان، لطفاً به کانال رسمی ما در پیام‌رسان بله مراجعه کنید.",
        baleLink: "https://ble.ir/madrse_man"
      });
    }
    next();
  } catch (e) {
    res.status(500).json({ ok: false, error: "خطای سرور در بررسی اشتراک" });
  }
}

// میدل‌ور بررسی اشتراک معلم (از طریق مدیرش)
async function checkTeacherSubscription(req, res, next) {
  try {
    const result = await pool.query(`
      SELECT a.subscription_active, a.subscription_expires_at 
      FROM teachers t JOIN admins a ON t.admin_id = a.id 
      WHERE t.id = $1
    `, [req.user.id]);
    
    if (result.rows.length === 0) return res.status(404).json({ ok: false, error: "معلم پیدا نشد" });
    
    const admin = result.rows[0];
    const isExpired = !admin.subscription_active || (admin.subscription_expires_at && new Date(admin.subscription_expires_at) < new Date());
    
    if (isExpired) {
      return res.status(403).json({ 
        ok: false, 
        error: "SUBSCRIPTION_EXPIRED",
        message: "اشتراک سالانه مدرسه شما به پایان رسیده است. لطفاً به مدیر مدرسه اطلاع دهید."
      });
    }
    next();
  } catch (e) {
    res.status(500).json({ ok: false, error: "خطای سرور در بررسی اشتراک" });
  }
}

function authMiddleware(requiredRole) {
  return (req, res, next) => {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) return res.status(401).json({ ok: false, error: "توکن نامعتبر" });
    const payload = verifyToken(token);
    if (!payload) return res.status(401).json({ ok: false, error: "توکن منقضی شده" });
    if (requiredRole && payload.role !== requiredRole) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });
    req.user = payload;
    next();
  };
}

// ================== Health & Owner ==================
app.get("/health", (_req, res) => res.json({ ok: true, status: "Live" }));

app.post("/api/verify-owner", async (req, res) => {
  const ownerSecret = escapeStr(req.body?.ownerSecret);
  if (!safeCompare(ownerSecret, OWNER_SECRET)) return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
  res.json({ ok: true });
});

app.post("/api/owner/admins", async (req, res) => {
  const ownerSecret = escapeStr(req.body?.ownerSecret);
  if (!safeCompare(ownerSecret, OWNER_SECRET)) return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
  const result = await pool.query(`SELECT id, username, school_name, subscription_code, subscription_active, subscription_expires_at, created_at, (SELECT COUNT(*) FROM teachers WHERE admin_id = admins.id) as teacher_count FROM admins ORDER BY id DESC`);
  res.json({ ok: true, admins: result.rows });
});

app.post("/api/owner/delete-admin", async (req, res) => {
  const ownerSecret = escapeStr(req.body?.ownerSecret);
  if (!safeCompare(ownerSecret, OWNER_SECRET)) return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
  await pool.query("DELETE FROM admins WHERE id = $1", [parseInt(req.body?.adminId)]);
  res.json({ ok: true });
});

app.post("/api/owner/renew-admin", async (req, res) => {
  const ownerSecret = escapeStr(req.body?.ownerSecret);
  if (!safeCompare(ownerSecret, OWNER_SECRET)) return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
  const adminId = parseInt(req.body?.adminId);
  await pool.query(`UPDATE admins SET subscription_active = true, subscription_expires_at = NOW() + INTERVAL '1 year' WHERE id = $1`, [adminId]);
  res.json({ ok: true });
});

// ================== Setup Admin ==================
app.post("/api/setup/admin", async (req, res) => {
  const ownerSecret = escapeStr(req.body?.ownerSecret);
  if (!safeCompare(ownerSecret, OWNER_SECRET)) return res.status(403).json({ ok: false, error: "رمز مالک اشتباه است" });
  const username = normalizeUsername(req.body?.username);
  const password = normalizePassword(req.body?.password);
  const schoolName = escapeStr(req.body?.schoolName);
  
  const exists = await pool.query("SELECT id FROM admins WHERE username = $1", [username]);
  if (exists.rows.length > 0) return res.status(409).json({ ok: false, error: "نام کاربری تکراری" });

  const hashed = await bcrypt.hash(password, 10);
  const subCode = "MAD-" + crypto.randomBytes(3).toString("hex").toUpperCase();
  const result = await pool.query(
    `INSERT INTO admins (username, password, school_name, subscription_code, subscription_active, subscription_expires_at, password_last_changed) 
     VALUES ($1, $2, $3, $4, true, NOW() + INTERVAL '1 year', NOW()) 
     RETURNING id, username, school_name, subscription_code, subscription_expires_at`,
    [username, hashed, schoolName, subCode]
  );
  res.json({ ok: true, admin: { id: result.rows[0].id, username, schoolName, subscriptionCode: subCode } });
});

// ================== Login & Auth ==================
app.post("/api/login/admin", async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const password = normalizePassword(req.body?.password);

  const result = await pool.query("SELECT * FROM admins WHERE username = $1", [username]);
  if (result.rows.length === 0) return res.status(401).json({ ok: false, error: "نام کاربری یا رمز اشتباه" });
  
  const admin = result.rows[0];
  const match = await bcrypt.compare(password, admin.password);
  if (!match) return res.status(401).json({ ok: false, error: "نام کاربری یا رمز اشتباه" });

  if (!admin.subscription_active || new Date(admin.subscription_expires_at) < new Date()) {
    return res.status(403).json({ 
        ok: false, error: "SUBSCRIPTION_EXPIRED", 
        message: "مدیر گرامی، اشتراک شما به پایان رسیده است.", baleLink: "https://ble.ir/madrse_man" 
    });
  }

  const token = signToken({ id: admin.id, role: "admin", username: admin.username });
  res.json({ ok: true, token, user: { id: admin.id, username: admin.username, schoolName: admin.school_name, role: "admin", mustChangePassword: admin.must_change_password } });
});

app.post("/api/login/teacher", async (req, res) => {
  const schoolName = escapeStr(req.body?.schoolName);
  const username = normalizeUsername(req.body?.username);
  const password = normalizePassword(req.body?.password);

  // حل باگ نام مدرسه: ما t.school_name (نامی که مدیر به معلم داده) را چک می‌کنیم
  const result = await pool.query(`
    SELECT t.*, a.subscription_active, a.subscription_expires_at, a.school_name as admin_school
    FROM teachers t JOIN admins a ON t.admin_id = a.id
    WHERE t.username = $1 AND (t.school_name = $2 OR a.school_name = $2)
  `, [username, schoolName]);

  if (result.rows.length === 0) return res.status(401).json({ ok: false, error: "نام مدرسه، نام کاربری یا رمز اشتباه است" });
  
  const teacher = result.rows[0];
  const match = await bcrypt.compare(password, teacher.password);
  if (!match) return res.status(401).json({ ok: false, error: "نام مدرسه، نام کاربری یا رمز اشتباه است" });

  if (!teacher.subscription_active || new Date(teacher.subscription_expires_at) < new Date()) {
    return res.status(403).json({ ok: false, error: "SUBSCRIPTION_EXPIRED", message: "اشتراک مدرسه به پایان رسیده است." });
  }

  const token = signToken({ id: teacher.id, role: "teacher", username: teacher.username });
  res.json({ ok: true, token, user: { id: teacher.id, username: teacher.username, schoolName: teacher.school_name, role: "teacher", mustChangePassword: teacher.must_change_password } });
});

app.post("/api/login/student", async (req, res) => {
  const className = escapeStr(req.body?.className);
  const name = escapeStr(req.body?.name);
  const password = normalizePassword(req.body?.password);

  const classResult = await pool.query("SELECT id FROM classes WHERE TRIM(name) = $1", [className]);
  if (classResult.rows.length === 0) return res.status(401).json({ ok: false, error: "کلاس پیدا نشد" });
  const classId = classResult.rows[0].id;

  const studentResult = await pool.query("SELECT * FROM students WHERE class_id = $1 AND TRIM(name) = $2", [classId, name]);
  if (studentResult.rows.length === 0) return res.status(401).json({ ok: false, error: "دانش‌آموز پیدا نشد" });

  const student = studentResult.rows[0];
  const match = await bcrypt.compare(password, student.password);
  if (!match) return res.status(401).json({ ok: false, error: "رمز اشتباه است" });

  const token = signToken({ id: student.id, role: "student", name: student.name, classId: student.class_id });
  // دانش‌آموز حتی با پایان اشتراک مدیر هم می‌تواند وارد شود، پس اشتراک اینجا چک نمی‌شود.
  res.json({ ok: true, token, user: { id: student.id, name: student.name, classId: student.class_id, className, role: "student", mustChangePassword: student.must_change_password } });
});

// ================== مدیریت رمز عبور ==================
app.post("/api/user/change-password", async (req, res) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  const payload = verifyToken(token);
  if (!payload) return res.status(401).json({ ok: false, error: "توکن نامعتبر" });

  const oldPassword = normalizePassword(req.body?.oldPassword);
  const newPassword = normalizePassword(req.body?.newPassword);
  if (!oldPassword || !newPassword || newPassword.length < 6) return res.status(400).json({ ok: false, error: "رمز جدید باید حداقل ۶ کاراکتر باشد" });

  const table = payload.role === 'admin' ? 'admins' : payload.role === 'teacher' ? 'teachers' : 'students';
  const result = await pool.query(`SELECT password FROM ${table} WHERE id = $1`, [payload.id]);
  
  if (result.rows.length === 0) return res.status(404).json({ ok: false, error: "کاربر پیدا نشد" });
  const match = await bcrypt.compare(oldPassword, result.rows[0].password);
  if (!match) return res.status(401).json({ ok: false, error: "رمز فعلی اشتباه است" });

  const hashed = await bcrypt.hash(newPassword, 10);
  await pool.query(`UPDATE ${table} SET password = $1, must_change_password = false, password_last_changed = NOW() WHERE id = $2`, [hashed, payload.id]);
  
  res.json({ ok: true, message: "رمز با موفقیت تغییر یافت" });
});

// ================== پنل مدیر (Admin API) ==================
app.get("/api/admin/teachers", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const result = await pool.query(`
    SELECT t.id, t.username, t.school_name, t.must_change_password, t.created_at,
    (SELECT COUNT(*) FROM classes WHERE teacher_id = t.id) as class_count
    FROM teachers t WHERE t.admin_id = $1 ORDER BY t.id DESC
  `, [req.user.id]);
  res.json({ ok: true, teachers: result.rows });
});

app.post("/api/admin/teachers", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const schoolName = escapeStr(req.body?.schoolName);
  
  // ۱. جلوگیری از ثبت حساب تکراری (ترکیب مدرسه + یوزرنیم)
  const exists = await pool.query("SELECT id FROM teachers WHERE admin_id = $1 AND username = $2", [req.user.id, username]);
  if (exists.rows.length > 0) return res.status(409).json({ ok: false, error: "این حساب معلم با مشخصات مشابه قبلاً در سامانه ثبت شده است و امکان ایجاد حساب تکراری وجود ندارد." });

  const tempPassword = generateTempPassword();
  const hashed = await bcrypt.hash(tempPassword, 10);
  
  const result = await pool.query(
    `INSERT INTO teachers (admin_id, username, password, school_name, must_change_password, password_last_changed) 
     VALUES ($1, $2, $3, $4, true, NOW()) RETURNING id, username, school_name`,
    [req.user.id, username, hashed, schoolName || req.body?.adminSchool]
  );
  
  // رمز خام فقط یک‌بار برگردانده می‌شود
  res.json({ ok: true, teacher: result.rows[0], tempPassword });
});

app.post("/api/admin/reset-teacher-password/:id", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const teacherId = parseInt(req.params.id);
  const check = await pool.query("SELECT id, username FROM teachers WHERE id = $1 AND admin_id = $2", [teacherId, req.user.id]);
  if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });

  const tempPassword = generateTempPassword();
  const hashed = await bcrypt.hash(tempPassword, 10);
  await pool.query("UPDATE teachers SET password = $1, must_change_password = true WHERE id = $2", [hashed, teacherId]);

  res.json({ ok: true, tempPassword });
});

app.delete("/api/admin/teachers/:id", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  await pool.query("DELETE FROM teachers WHERE id = $1 AND admin_id = $2", [req.params.id, req.user.id]);
  res.json({ ok: true });
});

// ۱۳. جزئیات معلم برای مدیر
app.get("/api/admin/teacher-details/:id", authMiddleware("admin"), checkAdminSubscription, async (req, res) => {
  const teacherId = parseInt(req.params.id);
  
  // چک کردن اینکه معلم متعلق به همین مدیر است
  const check = await pool.query("SELECT id, username, school_name FROM teachers WHERE id = $1 AND admin_id = $2", [teacherId, req.user.id]);
  if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });

  const teacher = check.rows[0];
  
  // گرفتن کلاس‌ها
  const classesRes = await pool.query("SELECT * FROM classes WHERE teacher_id = $1", [teacherId]);
  const classes = classesRes.rows;

  let allStudentsCount = 0;
  const classesData = [];

  for (let cls of classes) {
    const studentsRes = await pool.query("SELECT id, name FROM students WHERE class_id = $1", [cls.id]);
    const students = studentsRes.rows;
    allStudentsCount += students.length;

    const gradesRes = await pool.query("SELECT * FROM grades WHERE class_id = $1", [cls.id]);
    const attendanceRes = await pool.query("SELECT * FROM attendance WHERE class_id = $1", [cls.id]);

    classesData.push({
      ...cls,
      students,
      grades: gradesRes.rows,
      attendance: attendanceRes.rows
    });
  }

  res.json({ ok: true, teacher, classes: classesData, stats: { classesCount: classes.length, studentsCount: allStudentsCount } });
});

// ================== پنل معلم (Teacher API) ==================
app.get("/api/teacher/classes", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query(`
    SELECT c.*, (SELECT COUNT(*) FROM students WHERE class_id = c.id) as student_count
    FROM classes c WHERE teacher_id = $1 ORDER BY c.id DESC
  `, [req.user.id]);
  res.json({ ok: true, classes: result.rows });
});

app.post("/api/teacher/classes", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query(`INSERT INTO classes (teacher_id, name, subject) VALUES ($1, $2, $3) RETURNING *`, [req.user.id, escapeStr(req.body.name), escapeStr(req.body.subject)]);
  res.json({ ok: true, class: result.rows[0] });
});

app.delete("/api/teacher/classes/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  await pool.query("DELETE FROM classes WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
  res.json({ ok: true });
});

app.get("/api/teacher/classes/:id/students", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query("SELECT id, name, must_change_password FROM students WHERE class_id = $1 ORDER BY name ASC", [req.params.id]);
  res.json({ ok: true, students: result.rows });
});

app.post("/api/teacher/classes/:id/students", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  let names = Array.isArray(req.body?.names) ? req.body.names : [req.body?.name];
  names = names.map(n => escapeStr(n)).filter(n => n);
  if (names.length === 0) return res.status(400).json({ ok: false, error: "نام دانش‌آموز الزامی است" });

  const created = [];
  for (const name of names) {
    const tempPassword = generateTempPassword();
    const hashed = await bcrypt.hash(tempPassword, 10);
    const result = await pool.query(
      `INSERT INTO students (class_id, name, password, must_change_password, password_last_changed) VALUES ($1, $2, $3, true, NOW()) RETURNING id, name`,
      [req.params.id, name, hashed]
    );
    created.push({ ...result.rows[0], tempPassword });
  }
  res.json({ ok: true, created });
});

app.post("/api/teacher/reset-student-password/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const studentId = parseInt(req.params.id);
  // چک اینکه دانش‌آموز متعلق به کلاس‌های همین معلم است
  const check = await pool.query(`
    SELECT s.id FROM students s JOIN classes c ON s.class_id = c.id 
    WHERE s.id = $1 AND c.teacher_id = $2
  `, [studentId, req.user.id]);
  
  if (check.rows.length === 0) return res.status(403).json({ ok: false, error: "دسترسی ندارید" });

  const tempPassword = generateTempPassword();
  const hashed = await bcrypt.hash(tempPassword, 10);
  await pool.query("UPDATE students SET password = $1, must_change_password = true WHERE id = $2", [hashed, studentId]);

  res.json({ ok: true, tempPassword });
});

app.delete("/api/teacher/students/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  await pool.query(`
    DELETE FROM students WHERE id = $1 AND class_id IN (SELECT id FROM classes WHERE teacher_id = $2)
  `, [req.params.id, req.user.id]);
  res.json({ ok: true });
});

// نمرات، حضور و غیاب، تکالیف، رویدادها (تغییرات جزئی برای امنیت)
app.get("/api/teacher/classes/:id/grades", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query("SELECT * FROM grades WHERE class_id = $1 ORDER BY id DESC", [req.params.id]);
  res.json({ ok: true, grades: result.rows });
});

app.post("/api/teacher/classes/:id/grades", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const studentCheck = await pool.query("SELECT name FROM students WHERE id = $1 AND class_id = $2", [req.body.studentId, req.params.id]);
  if (studentCheck.rows.length === 0) return res.status(404).json({ ok: false, error: "دانش‌آموز پیدا نشد" });

  const result = await pool.query(
    `INSERT INTO grades (class_id, student_id, student_name, grade, date) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [req.params.id, req.body.studentId, studentCheck.rows[0].name, req.body.grade, escapeStr(req.body.date) || new Date().toISOString().split("T")[0]]
  );
  res.json({ ok: true, grade: result.rows[0] });
});

app.delete("/api/teacher/grades/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  await pool.query(`DELETE FROM grades WHERE id = $1 AND class_id IN (SELECT id FROM classes WHERE teacher_id = $2)`, [req.params.id, req.user.id]);
  res.json({ ok: true });
});

app.get("/api/teacher/classes/:id/attendance", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const date = escapeStr(req.query.date);
  let query = "SELECT * FROM attendance WHERE class_id = $1";
  const params = [req.params.id];
  if (date) { query += " AND date = $2"; params.push(date); }
  const result = await pool.query(query, params);
  res.json({ ok: true, attendance: result.rows });
});

app.post("/api/teacher/classes/:id/attendance", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  if (req.body.status === "empty") {
    await pool.query("DELETE FROM attendance WHERE student_id = $1 AND date = $2", [req.body.studentId, req.body.date]);
    return res.json({ ok: true });
  }
  const result = await pool.query(
    `INSERT INTO attendance (class_id, student_id, date, status) VALUES ($1, $2, $3, $4)
     ON CONFLICT (student_id, date) DO UPDATE SET status = $4 RETURNING *`,
    [req.params.id, req.body.studentId, req.body.date, req.body.status]
  );
  res.json({ ok: true, attendance: result.rows[0] });
});

app.get("/api/teacher/assignments", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query("SELECT * FROM assignments WHERE teacher_id = $1 ORDER BY created_at DESC", [req.user.id]);
  res.json({ ok: true, assignments: result.rows });
});

app.post("/api/teacher/assignments", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query(
    `INSERT INTO assignments (teacher_id, class_name, title, description, due_date) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [req.user.id, escapeStr(req.body.className), escapeStr(req.body.title), escapeStr(req.body.description), escapeStr(req.body.dueDate)]
  );
  res.json({ ok: true, assignment: result.rows[0] });
});

app.delete("/api/teacher/assignments/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  await pool.query("DELETE FROM assignments WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
  res.json({ ok: true });
});

app.get("/api/teacher/events", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query("SELECT * FROM events WHERE teacher_id = $1 ORDER BY date DESC", [req.user.id]);
  res.json({ ok: true, events: result.rows });
});

app.post("/api/teacher/events", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  const result = await pool.query(
    `INSERT INTO events (teacher_id, class_name, title, description, date) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [req.user.id, escapeStr(req.body.className), escapeStr(req.body.title), escapeStr(req.body.description), escapeStr(req.body.date)]
  );
  res.json({ ok: true, event: result.rows[0] });
});

app.delete("/api/teacher/events/:id", authMiddleware("teacher"), checkTeacherSubscription, async (req, res) => {
  await pool.query("DELETE FROM events WHERE id = $1 AND teacher_id = $2", [req.params.id, req.user.id]);
  res.json({ ok: true });
});

// ================== پنل دانش‌آموز (Student API) ==================
// دانش‌آموز حتی اگر اشتراک مدیر تمام شود، می‌تواند وارد شود.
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
  if (classResult.rows.length === 0) return res.json({ ok: true, assignments: [] });
  const result = await pool.query(`
    SELECT a.*, t.username as teacher_name FROM assignments a JOIN teachers t ON a.teacher_id = t.id
    WHERE a.class_name = $1 ORDER BY a.created_at DESC`, [classResult.rows[0].name]);
  res.json({ ok: true, assignments: result.rows });
});

app.get("/api/student/events", authMiddleware("student"), async (req, res) => {
  const classResult = await pool.query("SELECT name FROM classes WHERE id = $1", [req.user.classId]);
  if (classResult.rows.length === 0) return res.json({ ok: true, events: [] });
  const result = await pool.query(`
    SELECT e.*, t.username as teacher_name FROM events e JOIN teachers t ON e.teacher_id = t.id
    WHERE e.class_name = $1 OR e.class_name = '' ORDER BY e.date DESC`, [classResult.rows[0].name]);
  res.json({ ok: true, events: result.rows });
});

// ================== 404 & Listen ==================
app.use((req, res) => res.status(404).json({ ok: false, error: "مسیر پیدا نشد" }));
app.listen(PORT, "0.0.0.0", () => console.log(`✅ Server is running on port ${PORT}`));