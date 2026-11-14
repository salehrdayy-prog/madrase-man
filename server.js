import express from "express";
import cors from "cors";
import pg from "pg";
import "dotenv/config";

const { Pool } = pg;

const app = express();
const PORT = process.env.PORT || 3000;
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const SUPABASE_DB_URL = process.env.SUPABASE_DB_URL;

if (!GROQ_API_KEY) { console.error("❌ GROQ_API_KEY تنظیم نشده است"); process.exit(1); }
if (!SUPABASE_DB_URL) { console.error("❌ SUPABASE_DB_URL تنظیم نشده است"); process.exit(1); }

const pool = new Pool({
  connectionString: SUPABASE_DB_URL,
  ssl: { rejectUnauthorized: false }
});

pool.connect()
  .then(() => console.log("✅ Connected to Supabase (PostgreSQL)"))
  .catch(err => console.error("❌ Supabase Connection Error:", err));

// ساخت جدول‌ها
const initDB = async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255),
        phone VARCHAR(255) UNIQUE,
        email VARCHAR(255) UNIQUE,
        password VARCHAR(255),
        role VARCHAR(50) DEFAULT 'user',
        coins INT DEFAULT 0,
        xp INT DEFAULT 0,
        plan VARCHAR(50) DEFAULT 'free'
      );
    `);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan VARCHAR(50) DEFAULT 'free';`);
    
    await pool.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id SERIAL PRIMARY KEY,
        buyer_id INT REFERENCES users(id),
        buyer_name VARCHAR(255),
        amount INT,
        label VARCHAR(255),
        status VARCHAR(50) DEFAULT 'pending',
        tracking_code VARCHAR(255),
        date VARCHAR(255)
      );
    `);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_code VARCHAR(255);`);
    
    await pool.query(`
      CREATE TABLE IF NOT EXISTS projects (
        id SERIAL PRIMARY KEY,
        user_id INT REFERENCES users(id),
        name VARCHAR(255),
        html TEXT,
        css TEXT,
        js TEXT,
        date VARCHAR(255)
      );
    `);
    
    await pool.query(`
      CREATE TABLE IF NOT EXISTS reviews (
        id SERIAL PRIMARY KEY,
        user_id INT REFERENCES users(id),
        user_name VARCHAR(255),
        text TEXT,
        rating INT,
        likes INT DEFAULT 0,
        date VARCHAR(255)
      );
    `);

    // 👈 جدول پیام‌ها (با قابلیت پاسخ)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS messages (
        id SERIAL PRIMARY KEY,
        user_id INT REFERENCES users(id),
        sender VARCHAR(50) DEFAULT 'admin', 
        text TEXT,
        is_read BOOLEAN DEFAULT false,
        date VARCHAR(255)
      );
    `);
    await pool.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender VARCHAR(50) DEFAULT 'admin';`);

    console.log("✅ Tables ready");
  } catch (e) {
    console.error("❌ Error creating tables:", e);
  }
};
initDB();

app.use(cors());
app.use(express.json({ limit: "10mb" }));

// ================== API ها ==================
app.get("/health", (_req, res) => res.json({ ok: true, status: "Live" }));

app.post("/api/register", async (req, res) => {
  try {
    const { name, phone, email, password } = req.body;
    const role = req.body.role || 'user'; 
    const existing = await pool.query('SELECT * FROM users WHERE phone = $1 OR email = $2', [phone, email]);
    if (existing.rows.length > 0) return res.status(400).json({ error: "شماره یا ایمیل تکراری است" });
    const newUser = await pool.query(
      'INSERT INTO users (name, phone, email, password, role) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [name, phone, email, password, role]
    );
    res.json({ ok: true, user: newUser.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

app.post("/api/login", async (req, res) => {
  try {
    const { loginValue, password } = req.body;
    const result = await pool.query(
      'SELECT * FROM users WHERE (phone = $1 OR email = $1) AND password = $2',
      [loginValue, password]
    );
    if (result.rows.length === 0) return res.status(401).json({ error: "اطلاعات اشتباه است" });
    res.json({ ok: true, user: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

app.get("/api/user/:id", async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM users WHERE id = $1', [req.params.id]);
    res.json({ ok: true, user: result.rows[0] });
  } catch (e) { res.status(500).json({ error: "کاربر پیدا نشد" }); }
});

// ================== اشتراک ==================
app.post("/api/subscribe", async (req, res) => {
  try {
    const { userId, plan } = req.body;
    const PLAN_COST = 1000; 
    const userResult = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
    if (userResult.rows.length === 0) return res.status(404).json({ error: "کاربر پیدا نشد" });
    const user = userResult.rows[0];
    if (user.plan === 'pro') return res.status(400).json({ error: "شما از قبل کاربر ویژه هستید" });
    if (user.coins < PLAN_COST) return res.status(400).json({ error: "سکه کافی نیست!" });

    const updatedUserResult = await pool.query(
      'UPDATE users SET coins = coins - $1, plan = $2 WHERE id = $3 RETURNING *',
      [PLAN_COST, plan, userId]
    );
    res.json({ ok: true, user: updatedUserResult.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

// ================== سفارشات ==================
app.post("/api/orders", async (req, res) => {
  try {
    const { buyerId, buyerName, amount, label, trackingCode } = req.body; 
    const date = new Date().toLocaleDateString("fa-IR");
    await pool.query(
      'INSERT INTO orders (buyer_id, buyer_name, amount, label, tracking_code, date) VALUES ($1, $2, $3, $4, $5, $6)',
      [buyerId, buyerName, amount, label, trackingCode, date] 
    );
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطا در ثبت سفارش" }); }
});

app.get("/api/admin/orders", async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM orders ORDER BY id DESC');
    res.json({ ok: true, orders: result.rows });
  } catch (e) { res.status(500).json({ error: "خطای سرور" }); }
});

app.post("/api/admin/approve", async (req, res) => {
  try {
    const { orderId } = req.body;
    const orderResult = await pool.query('SELECT * FROM orders WHERE id = $1 AND status = $2', [orderId, 'pending']);
    if (orderResult.rows.length === 0) return res.status(400).json({ error: "سفارش نامعتبر" });
    const order = orderResult.rows[0];
    await pool.query('UPDATE orders SET status = $1 WHERE id = $2', ['approved', orderId]);
    await pool.query('UPDATE users SET coins = coins + $1 WHERE id = $2', [order.amount, order.buyer_id]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

app.post("/api/admin/orders/delete", async (req, res) => {
  try {
    const { orderId } = req.body;
    await pool.query('DELETE FROM orders WHERE id = $1', [orderId]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

// ================== کاربران (ادمین) ==================
app.get("/api/admin/users", async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM users ORDER BY id DESC');
    res.json({ ok: true, users: result.rows });
  } catch (e) { res.status(500).json({ error: "خطای سرور" }); }
});

app.post("/api/admin/users/delete", async (req, res) => {
  try {
    const { userId } = req.body;
    await pool.query('DELETE FROM orders WHERE buyer_id = $1', [userId]);
    await pool.query('DELETE FROM projects WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM reviews WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM messages WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

// ================== پیام‌ها ==================
app.post("/api/admin/send-message", async (req, res) => {
  try {
    const { userId, text } = req.body;
    const date = new Date().toLocaleString("fa-IR");
    await pool.query(
      'INSERT INTO messages (user_id, sender, text, date) VALUES ($1, $2, $3, $4)',
      [userId, 'admin', text, date]
    );
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطا در ارسال پیام" }); }
});

app.get("/api/messages/:userId", async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM messages WHERE user_id = $1 ORDER BY id DESC', [req.params.userId]);
    res.json({ ok: true, messages: result.rows });
  } catch (e) { res.status(500).json({ error: "خطای سرور" }); }
});

app.post("/api/messages/read", async (req, res) => {
  try {
    const { messageId } = req.body;
    await pool.query('UPDATE messages SET is_read = true WHERE id = $1', [messageId]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: "خطای سرور" }); }
});

app.post("/api/messages/reply", async (req, res) => {
  try {
    const { userId, text } = req.body;
    const date = new Date().toLocaleString("fa-IR");
    await pool.query(
      'INSERT INTO messages (user_id, sender, text, date) VALUES ($1, $2, $3, $4)',
      [userId, 'user', text, date]
    );
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطا در ارسال پاسخ" }); }
});

app.post("/api/messages/delete", async (req, res) => {
  try {
    const { messageId } = req.body;
    await pool.query('DELETE FROM messages WHERE id = $1', [messageId]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطا در حذف پیام" }); }
});


// ================== پروژه‌ها ==================
app.post("/api/projects", async (req, res) => {
  try {
    const { userId, name, html, css, js, date } = req.body;
    const result = await pool.query(
      'INSERT INTO projects (user_id, name, html, css, js, date) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [userId, name, html, css, js, date]
    );
    res.json({ ok: true, project: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطا در ذخیره پروژه" }); }
});

app.get("/api/projects/:userId", async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM projects WHERE user_id = $1 ORDER BY id DESC', [req.params.userId]);
    res.json({ ok: true, projects: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطا در دریافت پروژه‌ها" }); }
});

// ================== نظرات ==================
app.post("/api/reviews", async (req, res) => {
  try {
    const { userId, userName, text, rating, date } = req.body;
    const result = await pool.query(
      'INSERT INTO reviews (user_id, user_name, text, rating, date) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [userId, userName, text, rating, date]
    );
    res.json({ ok: true, review: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطا در ثبت نظر" }); }
});

app.get("/api/reviews", async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM reviews ORDER BY id DESC');
    res.json({ ok: true, reviews: result.rows });
  } catch (e) { res.status(500).json({ error: "خطا در دریافت نظرات" }); }
});

app.post("/api/reviews/delete", async (req, res) => {
  try {
    const { reviewId, userId, userRole } = req.body;
    const reviewResult = await pool.query('SELECT * FROM reviews WHERE id = $1', [reviewId]);
    if (reviewResult.rows.length === 0) return res.status(404).json({ error: "نظر پیدا نشد" });
    const review = reviewResult.rows[0];
    if (userRole !== 'admin' && review.user_id !== userId) {
      return res.status(403).json({ error: "شما فقط می‌توانید نظر خودتان را حذف کنید" });
    }
    await pool.query('DELETE FROM reviews WHERE id = $1', [reviewId]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

app.post("/api/reviews/like", async (req, res) => {
  try {
    const { reviewId, action } = req.body; 
    const reviewResult = await pool.query('SELECT * FROM reviews WHERE id = $1', [reviewId]);
    if (reviewResult.rows.length === 0) return res.status(404).json({ error: "نظر پیدا نشد" });
    const currentLikes = reviewResult.rows[0].likes || 0;
    const newLikes = action === 'like' ? currentLikes + 1 : Math.max(0, currentLikes - 1);
    await pool.query('UPDATE reviews SET likes = $1 WHERE id = $2', [newLikes, reviewId]);
    res.json({ ok: true, likes: newLikes });
  } catch (e) { console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

// دریافت همه پیام‌های کاربران (برای ادمین)
app.get("/api/admin/messages", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT m.*, u.name as user_name
      FROM messages m
      JOIN users u ON m.user_id = u.id
      WHERE m.sender = 'user'
      ORDER BY m.id DESC
    `);
    res.json({ ok: true, messages: result.rows });
  } catch (e) { 
    console.error(e); 
    res.status(500).json({ error: "خطای سرور" }); 
  }
});
// ================== هوش مصنوعی ==================
const SYSTEM_PROMPT = `تو «نابغه‌کد» هستی؛ یک مشاور، ایده‌پرداز و مربی برنامه‌نویسی. ۱. ⛔ هرگز سلام تکراری نکن. ۲. 😊 از ایموجی استفاده کن. ۳. 🧠 اول نیاز کاربر رو بپرس، بعد کد بده. ۴. 💻 کدها رو داخل بلاک مارک‌داون بذار.`;

app.post("/api/chat", async (req, res) => {
  const { message, history, codeContext } = req.body || {};
  if (!message) return res.status(400).json({ error: "پیام نامعتبر است" });
  const safeHistory = Array.isArray(history) ? history.slice(-6) : [];
  let userContent = message;
  if (codeContext) userContent = `${message}\n\n[اطلاعات محیط]\n${codeContext}`;
  const messages = [{ role: "system", content: SYSTEM_PROMPT }, ...safeHistory, { role: "user", content: userContent }];

  try {
    const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${GROQ_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "openai/gpt-oss-120b", messages, temperature: 0.7, max_tokens: 3000 }),
    });
    const data = await r.json();
    if (!r.ok) return res.status(r.status).json({ error: data.error?.message || "Groq Error" });
    res.json({ reply: data.choices[0].message.content.trim() });
  } catch (e) { res.status(500).json({ error: "خطای داخلی سرور" }); }
});

app.listen(PORT, () => console.log(`✅ Server on port ${PORT}`));