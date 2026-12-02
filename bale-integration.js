
import express from "express";
import crypto from "crypto";
import bcrypt from "bcrypt";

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

  if (!config.token) throw new Error("BALE_BOT_TOKEN تنظیم نشده است.");
  if (!config.webhookSecret || config.webhookSecret.length < 32) {
    throw new Error("BALE_WEBHOOK_SECRET باید حداقل ۳۲ کاراکتر باشد.");
  }
  if (!config.ownerId) throw new Error("BALE_OWNER_ID تنظیم نشده است.");

  return config;
}

async function baleRequest(token, method, body = {}) {
  const response = await fetch(
    `https://tapi.bale.ai/bot${token}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );

  const data = await response.json().catch(() => null);

  if (!response.ok || !data?.ok) {
    throw new Error(
      data?.description || `Bale API error: ${response.status}`
    );
  }

  return data.result;
}

async function sendMessage(token, chatId, text, replyMarkup) {
  const body = { chat_id: chatId, text };
  if (replyMarkup) body.reply_markup = replyMarkup;
  return baleRequest(token, "sendMessage", body);
}

async function copyMessage(token, chatId, fromChatId, messageId) {
  return baleRequest(token, "copyMessage", {
    chat_id: chatId,
    from_chat_id: fromChatId,
    message_id: messageId
  });
}

// فوروارد پیام؛ نام فرستنده اصلی نمایش داده می‌شود.
async function forwardMessage(token, chatId, fromChatId, messageId) {
  return baleRequest(token, "forwardMessage", {
    chat_id: chatId,
    from_chat_id: fromChatId,
    message_id: messageId
  });
}

async function answerCallback(token, callbackId, text = "") {
  try {
    await baleRequest(token, "answerCallbackQuery", {
      callback_query_id: callbackId,
      text
    });
  } catch (error) {
    console.error("Callback error:", error.message);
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
        { text: "👥 کاربران", callback_data: "owner:users" }
      ],
      [{ text: "🛒 درخواست‌های خرید", callback_data: "owner:payments" }],
      [{ text: "🔄 درخواست‌های تمدید", callback_data: "owner:renewals" }],
      [{ text: "📢 پیام همگانی", callback_data: "owner:broadcast" }],
      [{ text: "⚙️ تنظیمات", callback_data: "owner:settings" }],
      [{ text: "📡 آزمایش کانال گزارش", callback_data: "owner:testchannel" }]
    ]
  };
}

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
    "SELECT state, data FROM bale_bot_states WHERE user_id = $1",
    [String(userId)]
  );
  return result.rows[0] || null;
}

async function clearState(pool, userId) {
  await pool.query(
    "DELETE FROM bale_bot_states WHERE user_id = $1",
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
    [String(user.id), user.first_name || "", user.username || ""]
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

// ارسال فاکتور برای مدیر با فوروارد
async function sendInvoiceToUser(pool, token, userId, requestId) {
  const template = await getInvoiceTemplate(pool);

  if (!template) {
    await sendMessage(
      token,
      userId,
      "هنوز فاکتور پرداخت توسط مالک ثبت نشده است."
    );
    return false;
  }

  try {
    console.log("Forwarding invoice:", {
      userId: String(userId),
      sourceChatId: template.chat_id,
      messageId: template.message_id,
      requestId
    });

    await forwardMessage(
      token,
      userId,
      template.chat_id,
      template.message_id
    );

    await setState(pool, userId, "waiting_receipt", { requestId });

    await sendMessage(
      token,
      userId,
      `فاکتور اشتراک به مبلغ ${PRICE_TOMAN.toLocaleString("en-US")} تومان ارسال شد.\n\n` +
      "پس از پرداخت، تصویر یا فایل رسید را همین‌جا ارسال کنید."
    );

    console.log("Invoice forwarded successfully:", requestId);
    return true;
  } catch (error) {
    console.error("Invoice forwarding failed:", {
      requestId,
      userId: String(userId),
      message: error.message,
      stack: error.stack
    });

    await sendMessage(
      token,
      userId,
      "ارسال فاکتور با خطا مواجه شد.\nلطفاً بعداً دوباره تلاش کنید."
    );

    return false;
  }
}

async function createPaymentRequest(pool, token, userId, details) {
  const result = await pool.query(
    `INSERT INTO bale_payment_requests
      (bale_user_id, admin_id, school_name, username,
       request_type, amount_toman, status)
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

  return sendInvoiceToUser(pool, token, userId, result.rows[0].id);
}

async function notifyOwnerAboutReceipt(pool, token, requestId, config) {
  const result = await pool.query(
    "SELECT * FROM bale_payment_requests WHERE id = $1",
    [requestId]
  );

  const request = result.rows[0];
  if (!request) return;

  const typeText =
    request.request_type === "buy" ? "خرید اشتراک" : "تمدید اشتراک";

  await sendMessage(
    token,
    config.ownerId,
    `📥 رسید پرداخت جدید\n\n` +
    `شماره درخواست: ${request.id}\n` +
    `نوع: ${typeText}\n` +
    `مدرسه: ${request.school_name}\n` +
    `نام کاربری: ${request.username || "ثبت نشده"}\n` +
    `مبلغ: ${PRICE_TOMAN.toLocaleString("en-US")} تومان`,
    {
      inline_keyboard: [[
        { text: "✅ تأیید پرداخت", callback_data: `approve:${request.id}` },
        { text: "❌ رد درخواست", callback_data: `reject:${request.id}` }
      ]]
    }
  );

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
        "⚠️ ارسال نسخه رسید ناموفق بود. رسید را در گفت‌وگوی کاربر بررسی کنید."
      );
    }
  }
}

async function listRequests(pool, token, config, status, title, type) {
  const result = await pool.query(
    `SELECT id, school_name, username, request_type,
            amount_toman, created_at, status
     FROM bale_payment_requests
     WHERE status = $1 AND request_type = $2
     ORDER BY created_at DESC
     LIMIT 15`,
    [status, type]
  );

  if (!result.rows.length) {
    return sendMessage(token, config.ownerId, `📭 ${title}\n\nدرخواستی وجود ندارد.`);
  }

  await sendMessage(token, config.ownerId, `📋 ${title}`);

  for (const item of result.rows) {
    await sendMessage(
      token,
      config.ownerId,
      `درخواست شماره ${item.id}\n` +
      `مدرسه: ${item.school_name}\n` +
      `نام کاربری: ${item.username || "—"}\n` +
      `مبلغ: ${Number(item.amount_toman).toLocaleString("en-US")} تومان`,
      {
        inline_keyboard: [[
          { text: "✅ تأیید", callback_data: `approve:${item.id}` },
          { text: "❌ رد", callback_data: `reject:${item.id}` }
        ]]
      }
    );
  }
}

async function showSchools(pool, token, ownerId) {
  const result = await pool.query(
    `SELECT id, school_name, username, subscription_active,
            subscription_expires_at
     FROM admins
     ORDER BY id DESC
     LIMIT 20`
  );

  if (!result.rows.length) {
    return sendMessage(token, ownerId, "هنوز مدرسه‌ای ثبت نشده است.");
  }

  await sendMessage(token, ownerId, "🏫 فهرست مدارس:");

  for (const admin of result.rows) {
    const expiry = admin.subscription_expires_at
      ? new Date(admin.subscription_expires_at).toLocaleDateString("fa-IR")
      : "ثبت نشده";

    await sendMessage(
      token,
      ownerId,
      `🏫 ${admin.school_name}\n` +
      `شناسه: ${admin.id}\n` +
      `نام کاربری: ${admin.username}\n` +
      `وضعیت اشتراک: ${admin.subscription_active ? "فعال" : "غیرفعال"}\n` +
      `پایان اشتراک: ${expiry}`
    );
  }
}

async function showUsers(pool, token, ownerId) {
  const result = await pool.query(
    `SELECT user_id, first_name, username, last_seen
     FROM bale_bot_users
     ORDER BY last_seen DESC
     LIMIT 30`
  );

  if (!result.rows.length) {
    return sendMessage(token, ownerId, "هنوز کاربری با ربات تعامل نکرده است.");
  }

  for (const user of result.rows) {
    await sendMessage(
      token,
      ownerId,
      `نام: ${user.first_name || "بدون نام"}\n` +
      `شناسه: ${user.user_id}\n` +
      `نام کاربری: ${user.username ? "@" + user.username : "ندارد"}`
    );
  }
}

async function showSettings(pool, token, config) {
  const template = await getInvoiceTemplate(pool);

  await sendMessage(
    token,
    config.ownerId,
    `⚙️ تنظیمات ربات\n\n` +
    `مبلغ اشتراک: ${PRICE_TOMAN.toLocaleString("en-US")} تومان\n` +
    `فاکتور ذخیره‌شده: ${template ? "✅ موجود" : "❌ ثبت نشده"}\n` +
    `کانال گزارش: ${config.reportChannelId ? "✅ تنظیم شده" : "❌ تنظیم نشده"}\n\n` +
    "برای ثبت فاکتور، فاکتور را از حساب مالک برای ربات بفرستید."
  );
}

// آزمایش کانال گزارش
async function testReportChannel(token, config) {
  if (!config.reportChannelId) {
    return sendMessage(
      token,
      config.ownerId,
      "❌ شناسه کانال تنظیم نشده است.\n\n" +
      "متغیر BALE_REPORT_CHANNEL_ID را در Render اضافه کنید."
    );
  }

  try {
    await sendMessage(
      token,
      config.reportChannelId,
      "📡 تست اتصال ربات مدیریت مدرسه به کانال گزارش\n\n✅ اتصال موفق است."
    );

    await sendMessage(
      token,
      config.ownerId,
      "✅ پیام آزمایشی با موفقیت در کانال ارسال شد."
    );
  } catch (error) {
    console.error("Channel test error:", error);
    await sendMessage(
      token,
      config.ownerId,
      `❌ ارسال پیام آزمایشی ناموفق بود:\n${error.message}\n\n` +
      "بررسی کنید ربات در کانال عضو و مجاز به ارسال پیام باشد."
    );
  }
}

async function publishReport(token, config, request, admin) {
  if (!config.reportChannelId) {
    console.log("Report channel is not configured.");
    return;
  }

  const typeText =
    request.request_type === "buy" ? "خرید اشتراک" : "تمدید اشتراک";

  const text =
    `✅ پرداخت تأیید شد\n\n` +
    `نوع عملیات: ${typeText}\n` +
    `نام مدرسه: ${admin.school_name}\n` +
    `مبلغ: ${PRICE_TOMAN.toLocaleString("en-US")} تومان\n` +
    `وضعیت: موفق`;

  try {
    await sendMessage(token, config.reportChannelId, text);
    console.log("Payment report published:", request.id);
  } catch (error) {
    console.error("Report channel error:", error.message);
  }
}

async function approveRequest(pool, token, config, requestId) {
  const client = await pool.connect();

  let request;
  let admin;
  let temporaryPassword = null;

  try {
    await client.query("BEGIN");

    const found = await client.query(
      `SELECT * FROM bale_payment_requests
       WHERE id = $1 FOR UPDATE`,
      [requestId]
    );

    request = found.rows[0];

    if (!request) throw new Error("درخواست پیدا نشد.");
    if (request.status !== "pending_review") {
      throw new Error("این درخواست در انتظار بررسی نیست یا قبلاً بررسی شده است.");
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
         SET admin_id = $2, status = 'approved',
             reviewed_at = NOW(), updated_at = NOW()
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
         SET status = 'approved', reviewed_at = NOW(), updated_at = NOW()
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
      `✅ خرید اشتراک تأیید شد.\n\n` +
      `مدرسه: ${admin.school_name}\n` +
      `نام کاربری: ${admin.username}\n` +
      `رمز عبور موقت: ${temporaryPassword}\n` +
      `کد اشتراک: ${admin.subscription_code}\n` +
      `اعتبار تا: ${expiry}\n\n` +
      "اطلاعات ورود را در جای امن نگهداری کنید."
    );

    await sendMessage(
      token,
      config.ownerId,
      `✅ خرید اشتراک تأیید شد.\n` +
      `مدرسه: ${admin.school_name}\n` +
      `نام کاربری: ${admin.username}\n` +
      `کد اشتراک: ${admin.subscription_code}`
    );
  } else {
    await sendMessage(
      token,
      request.bale_user_id,
      `✅ تمدید اشتراک مدرسه ${admin.school_name} انجام شد.\n` +
      `کد اشتراک: ${admin.subscription_code}\n` +
      `اعتبار تا: ${expiry}`
    );

    await sendMessage(
      token,
      config.ownerId,
      `✅ تمدید اشتراک انجام شد.\n` +
      `مدرسه: ${admin.school_name}\n` +
      `اعتبار تا: ${expiry}`
    );
  }

  await publishReport(token, config, request, admin);
}

async function rejectRequest(pool, token, config, requestId) {
  const result = await pool.query(
    `UPDATE bale_payment_requests
     SET status = 'rejected', reviewed_at = NOW(), updated_at = NOW()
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
    "❌ درخواست اشتراک شما تأیید نشد.\nاگر فکر می‌کنید اشتباهی رخ داده، با پشتیبانی تماس بگیرید."
  );

  await sendMessage(token, config.ownerId, `درخواست شماره ${requestId} رد شد.`);
}

async function handleOwnerCallback(pool, token, config, callback) {
  const data = callback.data || "";
  const ownerId = String(callback.from?.id || "");

  if (ownerId !== String(config.ownerId)) {
    return answerCallback(token, callback.id, "اجازه انجام این عملیات را ندارید.");
  }

  await answerCallback(token, callback.id);

  if (data === "owner:schools") {
    return showSchools(pool, token, config.ownerId);
  }

  if (data === "owner:users") {
    return showUsers(pool, token, config.ownerId);
  }

  if (data === "owner:payments") {
    return listRequests(pool, token, config, "pending_review", "درخواست‌های خرید", "buy");
  }

  if (data === "owner:renewals") {
    return listRequests(pool, token, config, "pending_review", "درخواست‌های تمدید", "renew");
  }

  if (data === "owner:settings") {
    return showSettings(pool, token, config);
  }

  if (data === "owner:testchannel") {
    return testReportChannel(token, config);
  }

  if (data === "owner:broadcast") {
    await setState(pool, ownerId, "waiting_broadcast", {});
    return sendMessage(token, ownerId, "پیام یا فایلی را برای ارسال همگانی بفرستید.");
  }

  if (data.startsWith("approve:")) {
    const id = Number(data.split(":")[1]);
    try {
      await approveRequest(pool, token, config, id);
    } catch (error) {
      console.error("Approve error:", error);
      await sendMessage(token, config.ownerId, `⚠️ تأیید انجام نشد:\n${error.message}`);
    }
    return;
  }

  if (data.startsWith("reject:")) {
    const id = Number(data.split(":")[1]);
    try {
      await rejectRequest(pool, token, config, id);
    } catch (error) {
      await sendMessage(token, config.ownerId, `⚠️ رد انجام نشد:\n${error.message}`);
    }
    return;
  }

  if (data.startsWith("detail:")) {
    const id = Number(data.split(":")[1]);
    const result = await pool.query(
      "SELECT * FROM bale_payment_requests WHERE id = $1",
      [id]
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

async function handleUserCallback(pool, token, config, callback) {
  const userId = String(callback.from?.id || "");
  const data = callback.data || "";

  await answerCallback(token, callback.id);

  if (data === "user:help") {
    return sendMessage(
      token,
      userId,
      "راهنمای خرید:\n\n" +
      "۱. خرید اشتراک را انتخاب کنید.\n" +
      "۲. نام مدرسه و نام کاربری را وارد کنید.\n" +
      "۳. فاکتور برای شما ارسال می‌شود.\n" +
      "۴. پس از پرداخت، رسید را ارسال کنید.\n" +
      "۵. پس از تأیید مالک، اشتراک فعال می‌شود.\n\n" +
      "مبلغ اشتراک سالانه: ۱۵۰ هزار تومان"
    );
  }

  if (data === "user:buy") {
    await setState(pool, userId, "buy_school_name", {});
    return sendMessage(token, userId, "🏫 نام مدرسه را وارد کنید:");
  }

  if (data === "user:renew") {
    await setState(pool, userId, "renew_code", {});
    return sendMessage(token, userId, "🔑 کد اشتراک مدرسه را وارد کنید:");
  }
}

async function handleReceipt(pool, token, config, message, state) {
  const userId = String(message.from.id);
  const requestId = Number(state.data?.requestId);

  const hasPhoto = Array.isArray(message.photo) && message.photo.length > 0;
  const hasDocument = Boolean(message.document);
  const hasText = Boolean(message.text);

  if (!hasPhoto && !hasDocument && !hasText) {
    return sendMessage(
      token,
      userId,
      "لطفاً تصویر رسید، فایل رسید یا توضیحات پرداخت را ارسال کنید."
    );
  }

  const type = hasPhoto ? "photo" : hasDocument ? "document" : "text";

  const result = await pool.query(
    `UPDATE bale_payment_requests
     SET status = 'pending_review',
         receipt_chat_id = $2,
         receipt_message_id = $3,
         receipt_type = $4,
         updated_at = NOW()
     WHERE id = $1 AND bale_user_id = $5
       AND status = 'awaiting_receipt'
     RETURNING id`,
    [requestId, String(message.chat.id), message.message_id, type, userId]
  );

  if (!result.rows.length) {
    await clearState(pool, userId);
    return sendMessage(
      token,
      userId,
      "درخواست پرداخت فعالی برای ثبت رسید پیدا نشد.",
      mainMenu()
    );
  }

  await clearState(pool, userId);

  await sendMessage(
    token,
    userId,
    "📨 رسید شما دریافت شد. پس از بررسی مالک، نتیجه اطلاع داده می‌شود."
  );

  await notifyOwnerAboutReceipt(pool, token, requestId, config);
}

async function handleBroadcast(pool, token, config, message) {
  const ownerId = String(message.from.id);

  const users = await pool.query(
    "SELECT user_id FROM bale_bot_users ORDER BY created_at ASC"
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
    } catch (error) {
      failed++;
      console.error("Broadcast error:", error.message);
    }
  }

  await clearState(pool, ownerId);

  await sendMessage(
    token,
    ownerId,
    `📢 ارسال همگانی تمام شد.\n\nموفق: ${sent}\nناموفق: ${failed}`
  );
}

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

  if (state.state === "buy_school_name") {
    if (text.length < 2 || text.length > 255) {
      return sendMessage(token, userId, "نام مدرسه معتبر نیست. دوباره وارد کنید:");
    }

    await setState(pool, userId, "buy_username", { schoolName: text });
    return sendMessage(token, userId, "👤 نام کاربری مدیر مدرسه را وارد کنید:");
  }

  if (state.state === "buy_username") {
    const username = text.replace(/^@/, "");

    if (!/^[\p{L}\p{N}_.-]{3,50}$/u.test(username)) {
      return sendMessage(
        token,
        userId,
        "نام کاربری باید ۳ تا ۵۰ کاراکتر و شامل حروف یا اعداد باشد."
      );
    }

    const existing = await pool.query(
      "SELECT id FROM admins WHERE username = $1",
      [username]
    );

    if (existing.rows.length) {
      return sendMessage(token, userId, "این نام کاربری قبلاً استفاده شده است. نام دیگری وارد کنید:");
    }

    const pending = await pool.query(
      `SELECT id FROM bale_payment_requests
       WHERE username = $1 AND request_type = 'buy'
       AND status IN ('awaiting_receipt', 'pending_review')`,
      [username]
    );

    if (pending.rows.length) {
      return sendMessage(token, userId, "برای این نام کاربری درخواست در حال بررسی وجود دارد.");
    }

    await clearState(pool, userId);

    return createPaymentRequest(pool, token, userId, {
      schoolName: state.data.schoolName,
      username,
      requestType: "buy"
    });
  }

  if (state.state === "renew_code") {
    const code = text.toUpperCase();

    const found = await pool.query(
      `SELECT id, school_name, username, subscription_active
       FROM admins WHERE UPPER(subscription_code) = $1`,
      [code]
    );

    if (!found.rows.length) {
      return sendMessage(token, userId, "❌ کد اشتراک پیدا نشد. دوباره بررسی کنید:");
    }

    const admin = found.rows[0];

    const pending = await pool.query(
      `SELECT id FROM bale_payment_requests
       WHERE admin_id = $1 AND request_type = 'renew'
       AND status IN ('awaiting_receipt', 'pending_review')`,
      [admin.id]
    );

    if (pending.rows.length) {
      return sendMessage(token, userId, "برای این مدرسه درخواست تمدید در حال بررسی وجود دارد.");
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

// ذخیره فاکتور مالک
async function captureOwnerInvoice(pool, config, update, message) {
  if (String(message.from?.id) !== String(config.ownerId)) return false;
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
    "✅ فاکتور پرداخت ذخیره شد و از این پس برای خرید و تمدید استفاده می‌شود."
  );

  console.log("Bale invoice template captured:", message.message_id);
  return true;
}

async function handleMessage(pool, config, update, message) {
  if (!message?.from || !message?.chat) return;

  const userId = String(message.from.id);

  if (await captureOwnerInvoice(pool, config, update, message)) return;

  if (message.chat.type !== "private") return;

  await saveBotUser(pool, message.from);

  const text = String(message.text || "").trim();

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

    if (text === "/schools") return showSchools(pool, config.token, userId);
    if (text === "/users") return showUsers(pool, config.token, userId);

    if (text === "/payments") {
      return listRequests(pool, config.token, config, "pending_review", "درخواست‌های خرید", "buy");
    }

    if (text === "/renewals") {
      return listRequests(pool, config.token, config, "pending_review", "درخواست‌های تمدید", "renew");
    }

    if (text === "/settings") return showSettings(pool, config.token, config);
    if (text === "/testchannel") return testReportChannel(config.token, config);

    if (text === "/broadcast") {
      await setState(pool, userId, "waiting_broadcast", {});
      return sendMessage(config.token, userId, "پیام یا فایل موردنظر برای ارسال همگانی را بفرستید.");
    }
  }

  if (text === "/start") {
    await clearState(pool, userId);
    return sendMessage(
      config.token,
      userId,
      "🎓 به ربات مدیریت مدرسه خوش آمدید.\n\n" +
      "از منوی زیر اشتراک را خریداری یا تمدید کنید.\n" +
      "مبلغ اشتراک سالانه: ۱۵۰ هزار تومان",
      mainMenu()
    );
  }

  if (text === "/cancel") {
    await clearState(pool, userId);
    return sendMessage(config.token, userId, "عملیات لغو شد.", mainMenu());
  }

  const state = await getState(pool, userId);

  if (state) {
    return handleTextState(pool, config.token, config, message, state);
  }

  if (text) {
    return sendMessage(config.token, userId, "برای شروع از منوی زیر استفاده کنید:", mainMenu());
  }
}

// دریافت پیام کانال و اعلام شناسه به مالک
async function handleChannelPost(config, channelPost) {
  if (!channelPost?.chat?.id) return;

  const chatId = String(channelPost.chat.id);
  const title = channelPost.chat.title || "بدون عنوان";

  console.log("Bale channel post received:", {
    channelId: chatId,
    title,
    messageId: channelPost.message_id
  });

  await sendMessage(
    config.token,
    config.ownerId,
    `📡 پیام کانال دریافت شد.\n\n` +
    `نام کانال: ${title}\n` +
    `شناسه کانال:\n${chatId}\n\n` +
    `برای تنظیم کانال گزارش، این شناسه را در متغیر BALE_REPORT_CHANNEL_ID در Render قرار بده.`
  );
}

export function createBaleRouter({ ownerSecret, pool }) {
  if (!pool) throw new Error("pool دیتابیس ارسال نشده است.");
  if (!ownerSecret) throw new Error("OWNER_SECRET تنظیم نشده است.");

  const config = getConfig();
  const router = express.Router();

  const dbReady = createTables(pool);

  router.post("/api/owner/bale/status", async (req, res) => {
    try {
      if (!safeCompare(req.headers["x-owner-secret"], ownerSecret)) {
        return res.status(403).json({ ok: false, error: "دسترسی غیرمجاز" });
      }

      const me = await baleRequest(config.token, "getMe");
      res.json({ ok: true, connected: true, bot: me });
    } catch (error) {
      res.status(500).json({ ok: false, connected: false, error: error.message });
    }
  });

  router.post("/api/owner/bale/connect", async (req, res) => {
    try {
      if (!safeCompare(req.headers["x-owner-secret"], ownerSecret)) {
        return res.status(403).json({ ok: false, error: "دسترسی غیرمجاز" });
      }

      await dbReady;

      const webhookUrl =
        `${config.webhookBaseUrl.replace(/\/+$/, "")}` +
        `/api/bale/webhook/${config.webhookSecret}`;

      const result = await baleRequest(config.token, "setWebhook", {
        url: webhookUrl
      });

      res.json({ ok: true, result, webhookUrl });
    } catch (error) {
      res.status(500).json({ ok: false, error: error.message });
    }
  });

  router.post("/api/owner/bale/disconnect", async (req, res) => {
    try {
      if (!safeCompare(req.headers["x-owner-secret"], ownerSecret)) {
        return res.status(403).json({ ok: false, error: "دسترسی غیرمجاز" });
      }

      const result = await baleRequest(config.token, "deleteWebhook", {});
      res.json({ ok: true, result });
    } catch (error) {
      res.status(500).json({ ok: false, error: error.message });
    }
  });

  router.post("/api/bale/webhook/:secret", async (req, res) => {
    if (!safeCompare(req.params.secret, config.webhookSecret)) {
      return res.status(403).json({ ok: false });
    }

    res.status(200).json({ ok: true });

    try {
      await dbReady;

      const update = req.body || {};

      if (update.message) {
        await handleMessage(pool, config, update, update.message);
        return;
      }

      if (update.channel_post) {
        await handleChannelPost(config, update.channel_post);
        return;
      }

      if (update.callback_query) {
        const callback = update.callback_query;
        const senderId = String(callback.from?.id || "");

        if (senderId === String(config.ownerId)) {
          await handleOwnerCallback(pool, config.token, config, callback);
        } else {
          await handleUserCallback(pool, config.token, config, callback);
        }
      }
    } catch (error) {
      console.error("Bale webhook processing error:", error);
    }
  });

  dbReady.catch(error => {
    console.error("Bale database initialization error:", error);
  });

  return router;
}
