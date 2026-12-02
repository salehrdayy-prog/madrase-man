// bale-integration.js
// ربات مدیریت مدرسه در بله
// خرید و تمدید اشتراک، دریافت رسید، تأیید مالک و گزارش تراکنش‌ها

import express from "express";
import crypto from "crypto";
import bcrypt from "bcrypt";

const router = express.Router();

const PRICE_TOMAN = 150000;

function safeCompare(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function getConfig() {
  const config = {
    token: process.env.BALE_BOT_TOKEN,
    webhookSecret: process.env.BALE_WEBHOOK_SECRET,
    ownerId: process.env.BALE_OWNER_ID,
    webhookBaseUrl:
      process.env.BALE_WEBHOOK_BASE_URL ||
      "https://madrase-man.onrender.com",
    reportChannelId: process.env.BALE_REPORT_CHANNEL_ID || ""
  };

  if (!config.token) throw new Error("متغیر BALE_BOT_TOKEN تنظیم نشده است.");

  if (!config.webhookSecret || config.webhookSecret.length < 32) {
    throw new Error("BALE_WEBHOOK_SECRET باید حداقل ۳۲ کاراکتر باشد.");
  }

  if (!config.ownerId) {
    throw new Error("متغیر BALE_OWNER_ID تنظیم نشده است.");
  }

  return config;
}

async function baleRequest(token, method, body = {}) {
  const url = `https://tapi.bale.ai/bot${token}/${method}`;

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  const data = await response.json().catch(() => null);

  if (!response.ok || !data?.ok) {
    throw new Error(
      data?.description || `خطا در ارتباط با بله (${response.status})`
    );
  }

  return data.result;
}

async function sendMessage(token, chatId, text, replyMarkup = undefined) {
  const body = {
    chat_id: chatId,
    text
  };

  if (replyMarkup) body.reply_markup = replyMarkup;

  return baleRequest(token, "sendMessage", body);
}

async function copyMessage(token, chatId, fromChatId, messageId, replyMarkup) {
  const body = {
    chat_id: chatId,
    from_chat_id: fromChatId,
    message_id: messageId
  };

  if (replyMarkup) body.reply_markup = replyMarkup;

  return baleRequest(token, "copyMessage", body);
}

async function answerCallback(token, callbackId, text = "") {
  try {
    await baleRequest(token, "answerCallbackQuery", {
      callback_query_id: callbackId,
      text
    });
  } catch (error) {
    console.error("Bale callback answer error:", error.message);
  }
}

function mainMenu() {
  return {
    inline_keyboard: [
      [{ text: "🛒 خرید اشتراک", callback_data: "user:buy" }],
      [{ text: "🔄 تمدید اشتراک", callback_data: "user:renew" }],
      [{ text: "📌 راهنمای خرید", callback_data: "user:help" }]
    ]
  };
}

function ownerMenu() {
  return {
    inline_keyboard: [
      [
        { text: "🏫 مدارس", callback_data: "owner:schools" },
        { text: "👥 کاربران ربات", callback_data: "owner:users" }
      ],
      [
        { text: "🛒 درخواست‌های خرید", callback_data: "owner:payments" }
      ],
      [
        { text: "🔄 درخواست‌های تمدید", callback_data: "owner:renewals" }
      ],
      [
        { text: "📢 ارسال پیام همگانی", callback_data: "owner:broadcast" }
      ],
      [
        { text: "⚙️ تنظیمات و فاکتور", callback_data: "owner:settings" }
      ]
    ]
  };
}

// ساخت جدول‌های موردنیاز ربات
async function createTables(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bale_bot_users (
      user_id TEXT PRIMARY KEY,
      first_name TEXT,
      username TEXT,
      last_seen TIMESTAMP DEFAULT NOW(),
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS bale_bot_states (
      user_id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      data JSONB DEFAULT '{}'::jsonb,
      updated_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS bale_payment_templates (
      id BIGSERIAL PRIMARY KEY,
      update_id BIGINT UNIQUE NOT NULL,
      chat_id TEXT NOT NULL,
      message_id BIGINT NOT NULL,
      sender_id TEXT NOT NULL,
      message_type TEXT,
      message_data JSONB DEFAULT '{}'::jsonb,
      status TEXT DEFAULT 'captured',
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS bale_payment_requests (
      id BIGSERIAL PRIMARY KEY,
      bale_user_id TEXT NOT NULL,
      admin_id INTEGER,
      school_name VARCHAR(255) NOT NULL,
      username VARCHAR(255),
      request_type VARCHAR(20) NOT NULL,
      amount_toman INTEGER NOT NULL DEFAULT 150000,
      status VARCHAR(30) NOT NULL DEFAULT 'awaiting_receipt',
      receipt_chat_id TEXT,
      receipt_message_id BIGINT,
      receipt_type TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      reviewed_at TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_bale_requests_status_type
      ON bale_payment_requests(status, request_type);

    CREATE INDEX IF NOT EXISTS idx_bale_requests_user
      ON bale_payment_requests(bale_user_id);
  `);
}

async function setState(pool, userId, state, data = {}) {
  await pool.query(
    `INSERT INTO bale_bot_states(user_id, state, data, updated_at)
     VALUES($1, $2, $3::jsonb, NOW())
     ON CONFLICT(user_id)
     DO UPDATE SET state = EXCLUDED.state,
                   data = EXCLUDED.data,
                   updated_at = NOW()`,
    [String(userId), state, JSON.stringify(data)]
  );
}

async function getState(pool, userId) {
  const result = await pool.query(
    `SELECT state, data
     FROM bale_bot_states
     WHERE user_id = $1`,
    [String(userId)]
  );

  return result.rows[0] || null;
}

async function clearState(pool, userId) {
  await pool.query(
    `DELETE FROM bale_bot_states WHERE user_id = $1`,
    [String(userId)]
  );
}

async function saveBotUser(pool, user) {
  await pool.query(
    `INSERT INTO bale_bot_users(user_id, first_name, username, last_seen)
     VALUES($1, $2, $3, NOW())
     ON CONFLICT(user_id)
     DO UPDATE SET first_name = EXCLUDED.first_name,
                   username = EXCLUDED.username,
                   last_seen = NOW()`,
    [
      String(user.id),
      user.first_name || "",
      user.username || ""
    ]
  );
}

async function getInvoiceTemplate(pool) {
  const result = await pool.query(
    `SELECT chat_id, message_id
     FROM bale_payment_templates
     WHERE status = 'captured'
     ORDER BY created_at DESC
     LIMIT 1`
  );

  return result.rows[0] || null;
}

// ارسال فاکتور ذخیره‌شده برای کاربر
async function sendInvoiceToUser(pool, token, userId, requestId) {
  const template = await getInvoiceTemplate(pool);

  if (!template) {
    await sendMessage(
      token,
      userId,
      "هنوز فاکتور پرداخت توسط مالک ربات ثبت نشده است.\nلطفاً کمی بعد دوباره تلاش کنید."
    );

    return false;
  }

  try {
    // از copyMessage استفاده می‌کنیم تا فرستنده اصلی فوروارد نشود.
    await copyMessage(
      token,
      userId,
      template.chat_id,
      template.message_id
    );

    await sendMessage(
      token,
      userId,
      `فاکتور اشتراک با مبلغ ${PRICE_TOMAN.toLocaleString("en-US")} تومان ارسال شد.\n\n` +
      "پس از پرداخت، تصویر یا فایل رسید را همین‌جا برای ربات بفرستید."
    );

    await setState(pool, userId, "waiting_receipt", {
      requestId
    });

    return true;
  } catch (error) {
    console.error("Invoice copy error:", error.message);

    await sendMessage(
      token,
      userId,
      "ارسال فاکتور از بله با خطا مواجه شد.\nلطفاً این پیام را به پشتیبانی اطلاع دهید."
    );

    return false;
  }
}

// ساخت درخواست خرید یا تمدید
async function createPaymentRequest(pool, token, userId, details) {
  const result = await pool.query(
    `INSERT INTO bale_payment_requests
      (bale_user_id, admin_id, school_name, username, request_type,
       amount_toman, status)
     VALUES($1, $2, $3, $4, $5, $6, 'awaiting_receipt')
     RETURNING id`,
    [
      String(userId),
      details.adminId || null,
      details.schoolName,
      details.username || null,
      details.requestType,
      PRICE_TOMAN
    ]
  );

  const requestId = result.rows[0].id;

  return sendInvoiceToUser(pool, token, userId, requestId);
}

// اطلاع به مالک درباره رسید
async function notifyOwnerAboutReceipt(pool, token, requestId) {
  const result = await pool.query(
    `SELECT *
     FROM bale_payment_requests
     WHERE id = $1`,
    [requestId]
  );

  const request = result.rows[0];
  if (!request) return;

  const config = getConfig();

  const typeText =
    request.request_type === "buy" ? "خرید اشتراک" : "تمدید اشتراک";

  const text =
    `📥 رسید پرداخت جدید\n\n` +
    `شماره درخواست: ${request.id}\n` +
    `نوع درخواست: ${typeText}\n` +
    `نام مدرسه: ${request.school_name}\n` +
    `نام کاربری: ${request.username || "ثبت نشده"}\n` +
    `مبلغ: ${PRICE_TOMAN.toLocaleString("en-US")} تومان\n\n` +
    "رسید پرداخت در پیام بعدی ارسال شده است.\n" +
    "پس از بررسی پرداخت، درخواست را تأیید یا رد کنید.";

  await sendMessage(token, config.ownerId, text, {
    inline_keyboard: [
      [
        {
          text: "✅ تأیید پرداخت",
          callback_data: `approve:${request.id}`
        },
        {
          text: "❌ رد درخواست",
          callback_data: `reject:${request.id}`
        }
      ]
    ]
  });

  if (request.receipt_chat_id && request.receipt_message_id) {
    try {
      await copyMessage(
        token,
        config.ownerId,
        request.receipt_chat_id,
        request.receipt_message_id
      );
    } catch (error) {
      console.error("Receipt copy error:", error.message);

      await sendMessage(
        token,
        config.ownerId,
        "⚠️ ارسال نسخه رسید به مالک ناموفق بود. لطفاً رسید را از گفت‌وگوی کاربر بررسی کنید."
      );
    }
  }
}

// نمایش درخواست‌ها با تفکیک خرید و تمدید
async function listRequests(
  pool,
  token,
  config,
  status,
  title,
  requestType
) {
  const result = await pool.query(
    `SELECT id, school_name, username, request_type,
            amount_toman, created_at
     FROM bale_payment_requests
     WHERE status = $1 AND request_type = $2
     ORDER BY created_at DESC
     LIMIT 15`,
    [status, requestType]
  );

  if (!result.rows.length) {
    await sendMessage(
      token,
      config.ownerId,
      `📭 ${title}\n\nدرخواستی وجود ندارد.`
    );

    return;
  }

  await sendMessage(token, config.ownerId, `📋 ${title}`);

  for (const item of result.rows) {
    const typeText = item.request_type === "buy" ? "خرید" : "تمدید";

    const text =
      `درخواست شماره ${item.id}\n` +
      `نوع: ${typeText}\n` +
      `مدرسه: ${item.school_name}\n` +
      `نام کاربری: ${item.username || "—"}\n` +
      `مبلغ: ${Number(item.amount_toman).toLocaleString("en-US")} تومان`;

    const buttons = [];

    if (item.status === "pending_review") {
      buttons.push([
        {
          text: "✅ تأیید",
          callback_data: `approve:${item.id}`
        },
        {
          text: "❌ رد",
          callback_data: `reject:${item.id}`
        }
      ]);
    }

    await sendMessage(token, config.ownerId, text, {
      inline_keyboard: buttons.length
        ? buttons
        : [[
            {
              text: "مشاهده درخواست",
              callback_data: `detail:${item.id}`
            }
          ]]
    });
  }
}

// فهرست مدارس
async function showSchools(pool, token, ownerId) {
  const result = await pool.query(
    `SELECT id, school_name, username, subscription_active,
            subscription_expires_at
     FROM admins
     ORDER BY created_at DESC
     LIMIT 20`
  );

  if (!result.rows.length) {
    return sendMessage(token, ownerId, "هنوز مدرسه‌ای ثبت نشده است.");
  }

  await sendMessage(token, ownerId, "🏫 فهرست مدارس:");

  for (const admin of result.rows) {
    const active = admin.subscription_active ? "فعال" : "غیرفعال";

    const expiry = admin.subscription_expires_at
      ? new Date(admin.subscription_expires_at).toLocaleDateString("fa-IR")
      : "ثبت نشده";

    await sendMessage(
      token,
      ownerId,
      `🏫 ${admin.school_name}\n` +
      `شناسه: ${admin.id}\n` +
      `نام کاربری: ${admin.username}\n` +
      `وضعیت اشتراک: ${active}\n` +
      `پایان اشتراک: ${expiry}`
    );
  }
}

// فهرست کاربران ربات
async function showUsers(pool, token, ownerId) {
  const result = await pool.query(
    `SELECT user_id, first_name, username, last_seen
     FROM bale_bot_users
     ORDER BY last_seen DESC
     LIMIT 30`
  );

  if (!result.rows.length) {
    return sendMessage(
      token,
      ownerId,
      "هنوز کاربری با ربات تعامل نکرده است."
    );
  }

  let text = "👥 کاربران اخیر ربات:\n\n";

  for (const user of result.rows) {
    text +=
      `نام: ${user.first_name || "بدون نام"}\n` +
      `شناسه: ${user.user_id}\n` +
      `نام کاربری: ${user.username ? "@" + user.username : "ندارد"}\n\n`;
  }

  await sendMessage(token, ownerId, text);
}

// تنظیمات
async function showSettings(pool, token, config) {
  const template = await getInvoiceTemplate(pool);

  await sendMessage(
    token,
    config.ownerId,
    `⚙️ تنظیمات ربات\n\n` +
    `مبلغ اشتراک: ${PRICE_TOMAN.toLocaleString("en-US")} تومان\n` +
    `فاکتور ذخیره‌شده: ${template ? "✅ موجود" : "❌ ثبت نشده"}\n` +
    `کانال گزارش: ${config.reportChannelId ? "تنظیم شده" : "تنظیم نشده"}\n\n` +
    "برای ثبت یا تغییر فاکتور، فاکتور جدید را از حساب مالک در گفت‌وگوی ربات یا گروهی که ربات عضو آن است ارسال کنید."
  );
}

// ارسال گزارش پرداخت به کانال
async function publishReport(token, config, request, admin) {
  if (!config.reportChannelId) return;

  const typeText =
    request.request_type === "buy" ? "خرید اشتراک" : "تمدید اشتراک";

  const text =
    `✅ پرداخت تأیید شد\n\n` +
    `نوع عملیات: ${typeText}\n` +
    `نام مدرسه: ${request.school_name}\n` +
    `مبلغ: ${PRICE_TOMAN.toLocaleString("en-US")} تومان\n` +
    `وضعیت: موفق`;

  try {
    await sendMessage(token, config.reportChannelId, text);
  } catch (error) {
    console.error("Report channel error:", error.message);
  }
}

// تأیید درخواست
async function approveRequest(pool, token, config, requestId) {
  const client = await pool.connect();

  let request;
  let admin;
  let temporaryPassword = null;

  try {
    await client.query("BEGIN");

    const found = await client.query(
      `SELECT *
       FROM bale_payment_requests
       WHERE id = $1
       FOR UPDATE`,
      [requestId]
    );

    request = found.rows[0];

    if (!request) {
      throw new Error("درخواست پیدا نشد.");
    }

    if (request.status !== "pending_review") {
      throw new Error(
        "این درخواست در وضعیت انتظار بررسی نیست یا قبلاً بررسی شده است."
      );
    }

    if (request.request_type === "buy") {
      temporaryPassword = crypto.randomBytes(5).toString("hex");

      const passwordHash = await bcrypt.hash(temporaryPassword, 10);

      const subscriptionCode =
        "MAD-" + crypto.randomBytes(3).toString("hex").toUpperCase();

      const created = await client.query(
        `INSERT INTO admins
          (username, password, school_name, subscription_code,
           subscription_active, subscription_expires_at,
           must_change_password, password_last_changed)
         VALUES($1, $2, $3, $4, true, NOW() + INTERVAL '1 year', false, NOW())
         RETURNING id, username, school_name, subscription_code,
                   subscription_expires_at`,
        [
          request.username,
          passwordHash,
          request.school_name,
          subscriptionCode
        ]
      );

      admin = created.rows[0];

      await client.query(
        `UPDATE bale_payment_requests
         SET admin_id = $2,
             status = 'approved',
             reviewed_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [requestId, admin.id]
      );
    } else {
      const updated = await client.query(
        `UPDATE admins
         SET subscription_active = true,
             subscription_expires_at =
               GREATEST(COALESCE(subscription_expires_at, NOW()), NOW())
               + INTERVAL '1 year'
         WHERE id = $1
         RETURNING id, username, school_name, subscription_code,
                   subscription_expires_at`,
        [request.admin_id]
      );

      if (!updated.rows.length) {
        throw new Error("مدرسه مربوط به درخواست تمدید پیدا نشد.");
      }

      admin = updated.rows[0];

      await client.query(
        `UPDATE bale_payment_requests
         SET status = 'approved',
             reviewed_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [requestId]
      );
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  const expiry = admin.subscription_expires_at
    ? new Date(admin.subscription_expires_at).toLocaleDateString("fa-IR")
    : "ثبت نشده";

  if (request.request_type === "buy") {
    await sendMessage(
      token,
      request.bale_user_id,
      `✅ درخواست خرید اشتراک شما تأیید شد.\n\n` +
      `نام مدرسه: ${admin.school_name}\n` +
      `نام کاربری: ${admin.username}\n` +
      `رمز عبور موقت: ${temporaryPassword}\n` +
      `کد اشتراک: ${admin.subscription_code}\n` +
      `اعتبار تا: ${expiry}\n\n` +
      "اطلاعات ورود را در جای امن نگهداری کنید."
    );

    await sendMessage(
      token,
      config.ownerId,
      `✅ خرید اشتراک تأیید شد.\n\n` +
      `مدرسه: ${admin.school_name}\n` +
      `نام کاربری: ${admin.username}\n` +
      `رمز عبور موقت: ${temporaryPassword}\n` +
      `کد اشتراک: ${admin.subscription_code}`
    );
  } else {
    await sendMessage(
      token,
      request.bale_user_id,
      `✅ تمدید اشتراک مدرسه ${admin.school_name} با موفقیت انجام شد.\n\n` +
      `کد اشتراک: ${admin.subscription_code}\n` +
      `اعتبار تا: ${expiry}`
    );

    await sendMessage(
      token,
      config.ownerId,
      `✅ تمدید اشتراک انجام شد.\n\n` +
      `مدرسه: ${admin.school_name}\n` +
      `نام کاربری: ${admin.username}\n` +
      `اعتبار تا: ${expiry}`
    );
  }

  await publishReport(token, config, request, admin);
}

// رد درخواست
async function rejectRequest(pool, token, config, requestId) {
  const result = await pool.query(
    `UPDATE bale_payment_requests
     SET status = 'rejected',
         reviewed_at = NOW(),
         updated_at = NOW()
     WHERE id = $1 AND status = 'pending_review'
     RETURNING *`,
    [requestId]
  );

  if (!result.rows.length) {
    throw new Error("درخواست پیدا نشد یا قبلاً بررسی شده است.");
  }

  const request = result.rows[0];

  await sendMessage(
    token,
    request.bale_user_id,
    `❌ درخواست اشتراک شما تأیید نشد.\n\n` +
    "اگر فکر می‌کنید اشتباهی رخ داده است، با پشتیبانی تماس بگیرید."
  );

  await sendMessage(
    token,
    config.ownerId,
    `درخواست شماره ${requestId} رد شد.`
  );
}

// دکمه‌های پنل مالک
async function handleOwnerCallback(pool, token, config, callback) {
  const data = callback.data || "";
  const ownerId = String(callback.from?.id || "");

  if (ownerId !== String(config.ownerId)) {
    await answerCallback(
      token,
      callback.id,
      "شما اجازه انجام این عملیات را ندارید."
    );

    return;
  }

  await answerCallback(token, callback.id);

  if (data === "owner:schools") {
    return showSchools(pool, token, config.ownerId);
  }

  if (data === "owner:users") {
    return showUsers(pool, token, config.ownerId);
  }

  // فقط درخواست‌های خرید
  if (data === "owner:payments") {
    return listRequests(
      pool,
      token,
      config,
      "pending_review",
      "درخواست‌های خرید",
      "buy"
    );
  }

  // فقط درخواست‌های تمدید
  if (data === "owner:renewals") {
    return listRequests(
      pool,
      token,
      config,
      "pending_review",
      "درخواست‌های تمدید",
      "renew"
    );
  }

  if (data === "owner:settings") {
    return showSettings(pool, token, config);
  }

  if (data === "owner:broadcast") {
    await setState(pool, ownerId, "waiting_broadcast", {});

    return sendMessage(
      token,
      ownerId,
      "📢 پیام یا فایلی را که می‌خواهید برای کاربران ربات ارسال شود، همین‌جا بفرستید."
    );
  }

  if (data.startsWith("approve:")) {
    const requestId = Number(data.split(":")[1]);

    try {
      await approveRequest(pool, token, config, requestId);
    } catch (error) {
      console.error("Approve error:", error);

      await sendMessage(
        token,
        config.ownerId,
        `⚠️ تأیید انجام نشد:\n${error.message}`
      );
    }

    return;
  }

  if (data.startsWith("reject:")) {
    const requestId = Number(data.split(":")[1]);

    try {
      await rejectRequest(pool, token, config, requestId);
    } catch (error) {
      await sendMessage(
        token,
        config.ownerId,
        `⚠️ رد درخواست انجام نشد:\n${error.message}`
      );
    }

    return;
  }

  if (data.startsWith("detail:")) {
    const requestId = Number(data.split(":")[1]);

    const result = await pool.query(
      `SELECT *
       FROM bale_payment_requests
       WHERE id = $1`,
      [requestId]
    );

    if (!result.rows.length) {
      return sendMessage(token, config.ownerId, "درخواست پیدا نشد.");
    }

    const item = result.rows[0];

    return sendMessage(
      token,
      config.ownerId,
      `جزئیات درخواست ${item.id}\n` +
      `مدرسه: ${item.school_name}\n` +
      `نام کاربری: ${item.username || "—"}\n` +
      `نوع: ${item.request_type}\n` +
      `وضعیت: ${item.status}\n` +
      `مبلغ: ${Number(item.amount_toman).toLocaleString("en-US")} تومان`
    );
  }
}

// دکمه‌های کاربران
async function handleUserCallback(pool, token, config, callback) {
  const userId = String(callback.from?.id || "");
  const data = callback.data || "";

  await answerCallback(token, callback.id);

  if (data === "user:help") {
    return sendMessage(
      token,
      userId,
      "راهنمای خرید اشتراک:\n\n" +
      "۱. گزینه خرید اشتراک را انتخاب کنید.\n" +
      "۲. نام مدرسه و نام کاربری مدیر را وارد کنید.\n" +
      "۳. فاکتور پرداخت برای شما ارسال می‌شود.\n" +
      "۴. پس از پرداخت، رسید را برای ربات بفرستید.\n" +
      "۵. پس از بررسی و تأیید مالک، اطلاعات اشتراک ارسال می‌شود.\n\n" +
      "مبلغ اشتراک سالانه: ۱۵۰ هزار تومان"
    );
  }

  if (data === "user:buy") {
    await setState(pool, userId, "buy_school_name", {});

    return sendMessage(
      token,
      userId,
      "🏫 نام مدرسه را وارد کنید:"
    );
  }

  if (data === "user:renew") {
    await setState(pool, userId, "renew_code", {});

    return sendMessage(
      token,
      userId,
      "🔑 کد اشتراک مدرسه را وارد کنید:"
    );
  }
}

// دریافت رسید پرداخت
async function handleReceipt(pool, token, config, message, state) {
  const userId = String(message.from.id);
  const requestId = Number(state.data?.requestId);

  const hasPhoto =
    Array.isArray(message.photo) && message.photo.length > 0;

  const hasDocument = Boolean(message.document);
  const hasText = Boolean(message.text);

  if (!hasPhoto && !hasDocument && !hasText) {
    return sendMessage(
      token,
      userId,
      "لطفاً تصویر رسید، فایل رسید یا توضیحات پرداخت را ارسال کنید."
    );
  }

  const type = hasPhoto
    ? "photo"
    : hasDocument
      ? "document"
      : "text";

  const result = await pool.query(
    `UPDATE bale_payment_requests
     SET status = 'pending_review',
         receipt_chat_id = $2,
         receipt_message_id = $3,
         receipt_type = $4,
         updated_at = NOW()
     WHERE id = $1
       AND bale_user_id = $5
       AND status = 'awaiting_receipt'
     RETURNING id`,
    [
      requestId,
      String(message.chat.id),
      message.message_id,
      type,
      userId
    ]
  );

  if (!result.rows.length) {
    await clearState(pool, userId);

    return sendMessage(
      token,
      userId,
      "درخواست پرداخت فعالی برای ثبت رسید پیدا نشد. از منوی اصلی دوباره اقدام کنید.",
      mainMenu()
    );
  }

  await clearState(pool, userId);

  await sendMessage(
    token,
    userId,
    "📨 رسید شما دریافت شد.\nپس از بررسی مالک ربات، نتیجه از همین‌جا به شما اطلاع داده می‌شود."
  );

  await notifyOwnerAboutReceipt(pool, token, requestId);
}

// ارسال همگانی
async function handleBroadcast(pool, token, config, message) {
  const ownerId = String(message.from.id);

  const users = await pool.query(
    `SELECT user_id
     FROM bale_bot_users
     ORDER BY created_at ASC`
  );

  let sent = 0;
  let failed = 0;

  for (const user of users.rows) {
    try {
      await copyMessage(
        token,
        user.user_id,
        String(message.chat.id),
        message.message_id
      );

      sent++;
    } catch {
      failed++;
    }
  }

  await clearState(pool, ownerId);

  await sendMessage(
    token,
    ownerId,
    `📢 ارسال همگانی به پایان رسید.\n\n` +
    `ارسال موفق: ${sent}\n` +
    `ارسال ناموفق: ${failed}`
  );
}

// مدیریت مراحل دریافت اطلاعات
async function handleTextState(pool, token, config, message, state) {
  const userId = String(message.from.id);
  const text = String(message.text || "").trim();

  if (state.state === "waiting_receipt") {
    return handleReceipt(pool, token, config, message, state);
  }

  if (state.state === "waiting_broadcast") {
    if (userId !== String(config.ownerId)) {
      return clearState(pool, userId);
    }

    return handleBroadcast(pool, token, config, message);
  }

  // دریافت نام مدرسه برای خرید
  if (state.state === "buy_school_name") {
    if (text.length < 2 || text.length > 255) {
      return sendMessage(
        token,
        userId,
        "نام مدرسه معتبر نیست. دوباره وارد کنید:"
      );
    }

    await setState(pool, userId, "buy_username", {
      schoolName: text
    });

    return sendMessage(
      token,
      userId,
      "👤 نام کاربری مدیر مدرسه را وارد کنید:\n\n" +
      "این نام کاربری برای ورود مدیر به سامانه استفاده می‌شود."
    );
  }

  // دریافت نام کاربری مدیر؛ پشتیبانی از فارسی و انگلیسی
  if (state.state === "buy_username") {
    // حذف @ ابتدای نام کاربری
    const username = text.replace(/^@/, "");

    // حروف فارسی، انگلیسی، اعداد و علائم مجاز
    if (!/^[\p{L}\p{N}_.-]{3,50}$/u.test(username)) {
      return sendMessage(
        token,
        userId,
        "نام کاربری باید حداقل ۳ و حداکثر ۵۰ کاراکتر باشد.\n" +
        "می‌توانید از حروف فارسی، انگلیسی و اعداد استفاده کنید."
      );
    }

    // بررسی تکراری نبودن نام کاربری در مدیران
    const existing = await pool.query(
      `SELECT id
       FROM admins
       WHERE username = $1`,
      [username]
    );

    if (existing.rows.length) {
      return sendMessage(
        token,
        userId,
        "این نام کاربری قبلاً استفاده شده است. لطفاً نام دیگری وارد کنید:"
      );
    }

    // بررسی درخواست خرید در حال بررسی
    const pending = await pool.query(
      `SELECT id
       FROM bale_payment_requests
       WHERE username = $1
         AND request_type = 'buy'
         AND status IN ('awaiting_receipt', 'pending_review')`,
      [username]
    );

    if (pending.rows.length) {
      return sendMessage(
        token,
        userId,
        "برای این نام کاربری یک درخواست در حال بررسی وجود دارد. نام دیگری انتخاب کنید:"
      );
    }

    await clearState(pool, userId);

    return createPaymentRequest(pool, token, userId, {
      schoolName: state.data.schoolName,
      username,
      requestType: "buy"
    });
  }

  // دریافت کد اشتراک برای تمدید
  if (state.state === "renew_code") {
    const code = text.toUpperCase();

    const found = await pool.query(
      `SELECT id, school_name, username, subscription_active
       FROM admins
       WHERE UPPER(subscription_code) = $1`,
      [code]
    );

    if (!found.rows.length) {
      return sendMessage(
        token,
        userId,
        "❌ کد اشتراک پیدا نشد. کد را بررسی و دوباره وارد کنید:"
      );
    }

    const admin = found.rows[0];

    const pending = await pool.query(
      `SELECT id
       FROM bale_payment_requests
       WHERE admin_id = $1
         AND request_type = 'renew'
         AND status IN ('awaiting_receipt', 'pending_review')`,
      [admin.id]
    );

    if (pending.rows.length) {
      return sendMessage(
        token,
        userId,
        "برای این مدرسه یک درخواست تمدید در حال بررسی وجود دارد."
      );
    }

    await clearState(pool, userId);

    return createPaymentRequest(pool, token, userId, {
      adminId: admin.id,
      schoolName: admin.school_name,
      username: admin.username,
      requestType: "renew"
    });
  }
}

// ذخیره فاکتور ارسالی مالک
async function captureOwnerInvoice(pool, config, update, message) {
  if (String(message.from?.id) !== String(config.ownerId)) {
    return false;
  }

  if (!message.invoice) return false;

  await pool.query(
    `INSERT INTO bale_payment_templates
      (update_id, chat_id, message_id, sender_id,
       message_type, message_data, status)
     VALUES($1, $2, $3, $4, 'invoice', $5::jsonb, 'captured')
     ON CONFLICT(update_id)
     DO UPDATE SET chat_id = EXCLUDED.chat_id,
                   message_id = EXCLUDED.message_id,
                   message_data = EXCLUDED.message_data,
                   status = 'captured'`,
    [
      update.update_id,
      String(message.chat.id),
      message.message_id,
      String(message.from.id),
      JSON.stringify(message.invoice)
    ]
  );

  await sendMessage(
    config.token,
    message.chat.id,
    "✅ فاکتور اشتراک با موفقیت ذخیره شد.\n" +
    "از این پس برای درخواست‌های خرید و تمدید از همین فاکتور استفاده می‌شود."
  );

  console.log("Bale invoice template captured.");

  return true;
}

// پردازش پیام‌های دریافتی
async function handleMessage(pool, config, update, message) {
  if (!message?.from || !message?.chat) return;

  const userId = String(message.from.id);

  // ذخیره فاکتور فقط از حساب مالک
  if (await captureOwnerInvoice(pool, config, update, message)) {
    return;
  }

  // دستورات عمومی فقط در گفت‌وگوی خصوصی
  if (message.chat.type !== "private") return;

  await saveBotUser(pool, message.from);

  const text = String(message.text || "").trim();

  // دستورات مالک
  if (userId === String(config.ownerId)) {
    if (text === "/owner" || text === "/start") {
      await clearState(pool, userId);

      return sendMessage(
        config.token,
        userId,
        "👑 پنل مدیریت ربات مدیریت مدرسه",
        ownerMenu()
      );
    }

    if (text === "/schools") {
      return showSchools(pool, config.token, userId);
    }

    if (text === "/users") {
      return showUsers(pool, config.token, userId);
    }

    // فقط درخواست‌های خرید
    if (text === "/payments") {
      return listRequests(
        pool,
        config.token,
        config,
        "pending_review",
        "درخواست‌های خرید",
        "buy"
      );
    }

    // فقط درخواست‌های تمدید
    if (text === "/renewals") {
      return listRequests(
        pool,
        config.token,
        config,
        "pending_review",
        "درخواست‌های تمدید",
        "renew"
      );
    }

    if (text === "/settings") {
      return showSettings(pool, config.token, config);
    }

    if (text === "/broadcast") {
      await setState(pool, userId, "waiting_broadcast", {});

      return sendMessage(
        config.token,
        userId,
        "پیام یا فایلی را که می‌خواهید برای کاربران ارسال شود بفرستید."
      );
    }
  }

  // شروع کار کاربر
  if (text === "/start") {
    await clearState(pool, userId);

    return sendMessage(
      config.token,
      userId,
      "🎓 به ربات مدیریت مدرسه خوش آمدید.\n\n" +
      "از منوی زیر می‌توانید اشتراک سامانه را خریداری یا تمدید کنید.\n" +
      "مبلغ اشتراک سالانه: ۱۵۰ هزار تومان",
      mainMenu()
    );
  }

  if (text === "/cancel") {
    await clearState(pool, userId);

    return sendMessage(
      config.token,
      userId,
      "عملیات لغو شد.",
      mainMenu()
    );
  }

  const state = await getState(pool, userId);

  if (state) {
    return handleTextState(pool, config.token, config, message, state);
  }

  if (text) {
    return sendMessage(
      config.token,
      userId,
      "برای شروع از منوی زیر استفاده کنید:",
      mainMenu()
    );
  }
}

// ساخت و اتصال ربات به سرور اصلی
export function createBaleRouter({ ownerSecret, pool }) {
  if (!pool) {
    throw new Error(
      "برای ساخت ربات بله، pool دیتابیس باید ارسال شود."
    );
  }

  if (!ownerSecret) {
    throw new Error(
      "OWNER_SECRET برای اتصال ربات بله تنظیم نشده است."
    );
  }

  const config = getConfig();

  // ساخت جدول‌ها
  createTables(pool).catch(error => {
    console.error("Bale database initialization error:", error);
  });

  // بررسی وضعیت اتصال
  router.post("/api/owner/bale/status", async (req, res) => {
    try {
      if (!safeCompare(req.headers["x-owner-secret"], ownerSecret)) {
        return res.status(403).json({
          ok: false,
          error: "دسترسی غیرمجاز"
        });
      }

      const me = await baleRequest(config.token, "getMe");

      return res.json({
        ok: true,
        connected: true,
        bot: me
      });
    } catch (error) {
      return res.status(500).json({
        ok: false,
        connected: false,
        error: error.message
      });
    }
  });

  // اتصال وب‌هوک
  router.post("/api/owner/bale/connect", async (req, res) => {
    try {
      if (!safeCompare(req.headers["x-owner-secret"], ownerSecret)) {
        return res.status(403).json({
          ok: false,
          error: "دسترسی غیرمجاز"
        });
      }

      const webhookUrl =
        `${config.webhookBaseUrl.replace(/\/+$/, "")}` +
        `/api/bale/webhook/${config.webhookSecret}`;

      const result = await baleRequest(
        config.token,
        "setWebhook",
        { url: webhookUrl }
      );

      return res.json({
        ok: true,
        result,
        webhookUrl
      });
    } catch (error) {
      return res.status(500).json({
        ok: false,
        error: error.message
      });
    }
  });

  // قطع وب‌هوک
  router.post("/api/owner/bale/disconnect", async (req, res) => {
    try {
      if (!safeCompare(req.headers["x-owner-secret"], ownerSecret)) {
        return res.status(403).json({
          ok: false,
          error: "دسترسی غیرمجاز"
        });
      }

      const result = await baleRequest(
        config.token,
        "deleteWebhook",
        {}
      );

      return res.json({
        ok: true,
        result
      });
    } catch (error) {
      return res.status(500).json({
        ok: false,
        error: error.message
      });
    }
  });

  // دریافت پیام‌های بله
  router.post("/api/bale/webhook/:secret", async (req, res) => {
    if (!safeCompare(req.params.secret, config.webhookSecret)) {
      return res.status(403).json({ ok: false });
    }

    // پاسخ سریع به بله
    res.status(200).json({ ok: true });

    try {
      const update = req.body || {};

      if (update.message) {
        await handleMessage(
          pool,
          config,
          update,
          update.message
        );

        return;
      }

      if (update.callback_query) {
        const callback = update.callback_query;
        const senderId = String(callback.from?.id || "");

        if (senderId === String(config.ownerId)) {
          await handleOwnerCallback(
            pool,
            config.token,
            config,
            callback
          );
        } else {
          await handleUserCallback(
            pool,
            config.token,
            config,
            callback
          );
        }
      }
    } catch (error) {
      console.error("Bale webhook processing error:", error);
    }
  });

  return router;
}
