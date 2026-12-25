
import express from "express";
import crypto from "crypto";
import bcrypt from "bcrypt";
import {
  createDailyTask,
  getDailyTasks,
  completeDailyTask,
  getDailyDashboard,
  getNotifications,
  markNotificationRead,
  getUserPreferences,
  updateUserPreferences
} from "./daily-assistant.js";
import {
  getClassSchedule,
  getCalendarEvents,
  saveCalendarEvent,
  getAttendanceReminderSettings,
  updateAttendanceReminderSettings,
  getSchoolReport,
  getTeacherPerformanceReport,
  getDailyWorkspace,
  broadcastSchoolNotification,
  getSmartDailySummary
} from "./daily-assistant-extended.js";

const PRICE_TOMAN = 150000;
const PASSWORD_ENCRYPTION_KEY = crypto.createHash("sha256")
  .update(process.env.PASSWORD_ENCRYPTION_KEY || process.env.JWT_SECRET || "change-this-secret")
  .digest();

function encryptStoredPassword(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", PASSWORD_ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  return `${iv.toString("hex")}.${cipher.getAuthTag().toString("hex")}.${encrypted.toString("hex")}`;
}

function decryptStoredPassword(value) {
  if (!value) return null;
  try {
    const [ivHex, tagHex, dataHex] = String(value).split(".");
    if (!ivHex || !tagHex || !dataHex) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", PASSWORD_ENCRYPTION_KEY, Buffer.from(ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    return Buffer.concat([
      decipher.update(Buffer.from(dataHex, "hex")),
      decipher.final()
    ]).toString("utf8");
  } catch {
    return null;
  }
}

const BUTTONS = {
  BUY: "🛒 خرید اشتراک",
  RENEW: "🔄 تمدید اشتراک",
  CONNECT_ADMIN: "🔗 اتصال ربات به حساب مدیر",
  CONNECT_TEACHER: "👨‍🏫 اتصال ربات به حساب معلم",
  CONNECT_CANCEL: "❌ انصراف از اتصال",
  SELECT_ADMIN_ROLE: "👑 ورود با نقش مدیر",
  SELECT_TEACHER_ROLE: "👨‍🏫 ورود با نقش معلم",
  HELP: "📌 راهنمای خرید",
  MORE_FEATURES: "💡 یه قابلیت هم تو پیشنهاد بده",
  FEEDBACK: "📨 ثبت گزارش، مشکل یا پیشنهاد",
  FEEDBACK_BUG: "🐞 گزارش خطا",
  FEEDBACK_PROBLEM: "⚠️ گزارش مشکل",
  FEEDBACK_SUGGESTION: "💡 پیشنهاد قابلیت",
  FEEDBACK_OTHER: "📝 سایر موارد",
  OWNER_REPORTS: "📬 گزارش‌های کاربران",
  FEATURE_SUGGESTIONS: "💡 پیشنهادهای قابلیت سامانه",
  WEBHOOK_FAILED: "🧰 وب‌هوک‌های ناموفق",
  OWNER_PANEL: "👑 پنل مالک",
  MANAGER_PANEL: "🧪 پنل مدیر",

  SCHOOLS: "🏫 مدارس",
  USERS: "👥 کاربران",
  PAYMENTS: "🛒 درخواست‌های خرید",
  RENEWALS: "🔄 درخواست‌های تمدید",
  DELETE_ADMIN: "🗑 حذف مدیر",

  REQUIRED_CHANNELS: "📢 عضویت اجباری",
  ADD_REQUIRED_CHANNEL: "➕ افزودن کانال",
  LIST_REQUIRED_CHANNELS: "📋 فهرست کانال‌ها",
  REMOVE_REQUIRED_CHANNEL: "🗑 حذف کانال",
  TOGGLE_REQUIRED_CHANNELS: "🔄 روشن/خاموش عضویت اجباری",

  CONFIRM_DELETE: "⚠️ بله، حذف شود",
  BROADCAST: "📢 پیام همگانی",
  SETTINGS: "⚙️ تنظیمات",
  BACK: "🔙 بازگشت به منوی مالک",
  CANCEL: "❌ لغو عملیات",

  DAILY_WORKSPACE: "🗂 میز کار",
  DAILY_CALENDAR: "🗓 تقویم مدرسه",
  DAILY_CALENDAR_WEEK: "📅 مناسبت‌های هفته اخیر",
  DAILY_CALENDAR_MONTH: "🗓 مناسبت‌های ماه اخیر",
  DAILY_TASKS: "📌 وظایف",
  DAILY_SCHEDULE: "📚 برنامه کلاسی",
  DAILY_REPORTS: "📊 گزارش‌ها",
  DAILY_SETTINGS: "⚙️ تنظیمات و یادآوری‌ها",
  DAILY_ANNOUNCEMENTS: "📣 اعلام‌ها",
  MANAGE_TEACHERS: "👨‍🏫 مدیریت معلمان",
  ADD_TEACHER: "➕ افزودن معلم",
  LIST_TEACHERS: "📋 فهرست معلمان",
  DISABLE_TEACHER: "⛔ غیرفعال‌کردن معلم",
  ENABLE_TEACHER: "✅ فعال‌کردن معلم",
  TEACHER_MENU_BACK: "🔙 بازگشت از مدیریت معلمان",
  DAILY_LINK: "🔗 اتصال بله",
  DAILY_HELP: "❔ راهنما",
  DAILY_ADD_TASK: "➕ ثبت وظیفه",
  DAILY_ADD_EVENT: "➕ ثبت رویداد",
  DAILY_SEND_ANNOUNCEMENT: "📢 ارسال اعلام مدرسه",
  DAILY_TOGGLE_MORNING: "🌅 تغییر خلاصه صبح",
  DAILY_TOGGLE_REMINDER: "⏰ تغییر یادآوری‌ها",
  DAILY_TOGGLE_EVENING: "🌙 تغییر خلاصه پایان روز",
  DAILY_TOGGLE_ATTENDANCE: "📝 تغییر یادآور حضور و غیاب",
  DAILY_BACK: "🔙 منوی دستیار روزانه"
};

const MEMBERSHIP_CALLBACK = "check_membership";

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
    reportChannelId: process.env.BALE_REPORT_CHANNEL_ID || "",
    moreFeaturesUrl: process.env.BALE_MORE_FEATURES_URL || ""
  };

  if (!config.token) {
    throw new Error("BALE_BOT_TOKEN تنظیم نشده است.");
  }

  if (!config.webhookSecret || config.webhookSecret.length < 32) {
    throw new Error("BALE_WEBHOOK_SECRET باید حداقل ۳۲ کاراکتر باشد.");
  }

  if (!config.ownerId) {
    throw new Error("BALE_OWNER_ID تنظیم نشده است.");
  }

  return config;
}

function normalizeMessageId(messageId) {
  const id = Number(messageId);

  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error(`شناسه پیام نامعتبر است: ${messageId}`);
  }

  return id;
}

async function baleRequest(token, method, body = {}) {
  const response = await fetch(
    `https://tapi.bale.ai/bot${token}/${method}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    }
  );

  const data = await response.json().catch(() => null);

  if (!response.ok || !data?.ok) {
    console.error("Bale API request failed:", {
      method,
      payload: body,
      status: response.status,
      response: data
    });

    throw new Error(
      data?.description || `Bale API error: ${response.status}`
    );
  }

  return data.result;
}

async function sendMessage(token, chatId, text, replyMarkup) {
  const body = {
    chat_id: chatId,
    text
  };

  if (replyMarkup) {
    body.reply_markup = replyMarkup;
  }

  return baleRequest(token, "sendMessage", body);
}

/*
 * ارسال پیام و تلاش برای سنجاق‌کردن آن
 */
async function sendAndPinMessage(token, chatId, text, replyMarkup) {
  const sentMessage = await sendMessage(
    token,
    chatId,
    text,
    replyMarkup
  );

  try {
    if (!sentMessage?.message_id) {
      throw new Error("شناسه پیام ارسال‌شده دریافت نشد.");
    }

    await baleRequest(token, "pinChatMessage", {
      chat_id: String(chatId),
      message_id: normalizeMessageId(sentMessage.message_id),
      disable_notification: true
    });

    console.log("Message pinned successfully:", {
      chatId: String(chatId),
      messageId: sentMessage.message_id
    });
  } catch (error) {
    console.error("Pin message error:", {
      chatId: String(chatId),
      messageId: sentMessage?.message_id,
      error: error.message
    });
  }

  return sentMessage;
}

async function copyMessage(token, chatId, fromChatId, messageId) {
  return baleRequest(token, "copyMessage", {
    chat_id: chatId,
    from_chat_id: fromChatId,
    message_id: normalizeMessageId(messageId)
  });
}

async function forwardMessage(token, chatId, fromChatId, messageId) {
  const payload = {
    chat_id: chatId,
    from_chat_id: fromChatId,
    message_id: normalizeMessageId(messageId)
  };

  console.log("Bale forwardMessage payload:", payload);

  return baleRequest(token, "forwardMessage", payload);
}

// وضعیت خرید هر کاربر از دیتابیس خوانده می‌شود تا با پاک‌شدن تاریخچه چت نیز باقی بماند.
async function getUserPurchaseState(pool, userId) {
  const result = await pool.query(
    `SELECT
       EXISTS (
         SELECT 1 FROM bale_payment_requests
         WHERE bale_user_id = $1
           AND request_type = 'buy'
           AND (status = 'approved' OR admin_id IS NOT NULL)
       ) AS has_purchased,
       EXISTS (
         SELECT 1 FROM bale_payment_requests
         WHERE bale_user_id = $1
           AND request_type = 'buy'
           AND status IN ('awaiting_receipt', 'pending_review')
       ) AS purchase_pending`,
    [String(userId)]
  );
  return {
    hasPurchased: Boolean(result.rows[0]?.has_purchased),
    purchasePending: Boolean(result.rows[0]?.purchase_pending)
  };
}

function purchaseActionRows(purchaseState = {}) {
  if (purchaseState.hasPurchased) return [[{ text: BUTTONS.RENEW }]];
  if (purchaseState.purchasePending) return [];
  return [[{ text: BUTTONS.BUY }, { text: BUTTONS.RENEW }]];
}

function buildPurchaseKeyboard(purchaseState = {}) {
  return [
    ...purchaseActionRows(purchaseState),
    [{ text: BUTTONS.HELP }],
    [{ text: BUTTONS.CANCEL }]
  ];
}

// کیبورد خرید و تمدید؛ خرید برای خریدار تأییدشده دیگر نمایش داده نمی‌شود.
function mainMenu(purchaseState = {}) {
  return {
    keyboard: buildPurchaseKeyboard(purchaseState),
    resize_keyboard: true,
    is_persistent: true
  };
}

// منوی شروع و انتخاب نوع حساب برای اتصال ربات به همراه گزینه مناسب خرید/تمدید
function accountConnectionMenu(purchaseState = {}) {
  return {
    keyboard: [
      [{ text: BUTTONS.CONNECT_ADMIN }],
      [{ text: BUTTONS.CONNECT_TEACHER }],
      ...buildPurchaseKeyboard(purchaseState).filter(row =>
        !row.some(button => button.text === BUTTONS.CANCEL)
      )
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

function connectionInstruction(role) {
  const accountTitle = role === "admin" ? "مدیر" : "معلم";
  return (
    `🔗 راهنمای اتصال ربات به حساب ${accountTitle}\n\n` +
    "۱. از طریق اپلیکیشن وارد حساب خود شوید.\n" +
    "۲. از قسمت بالا روی دکمه «دستیار روزانه» کلیک کنید تا پنل ربات باز شود.\n" +
    "۳. از پنل بازشده روی دکمه «اتصال بله» کلیک کنید.\n" +
    "۴. روی «تولید رمز ۶ رقمی» بزنید.\n" +
    "۵. رمز تولیدشده را کپی کرده و همین‌جا در این چت ارسال کنید تا حساب شما متصل شود.\n\n" +
    "⏳ توجه: رمز اتصال موقت است و پس از پایان اعتبار باید رمز تازه تولید کنید.\n" +
    "برای لغو، دکمه «انصراف از اتصال» را بزنید.\n\n" +
    "لطفاً اکنون رمز ۶ رقمی را ارسال کنید."
  );
}

// کیبورد مالک
async function sendInlineUtilityButtons(token, userId, config) {
  const moreButton = config.moreFeaturesUrl
    ? { text: BUTTONS.MORE_FEATURES, url: config.moreFeaturesUrl }
    : { text: BUTTONS.MORE_FEATURES, callback_data: "more_features" };
  return sendMessage(token, userId,
    "برای دسترسی به بخش‌های تکمیلی و ثبت بازخورد از دکمه‌های شیشه‌ای زیر استفاده کنید:",
    { inline_keyboard: [[moreButton], [{ text: BUTTONS.FEEDBACK, callback_data: "start_feedback" }]] }
  );
}

function ownerMenu() {
  return {
    keyboard: [
      [
        { text: BUTTONS.SCHOOLS },
        { text: BUTTONS.USERS }
      ],
      [
        { text: BUTTONS.PAYMENTS },
        { text: BUTTONS.RENEWALS }
      ],
      [
        { text: BUTTONS.DELETE_ADMIN }
      ],
      [
        { text: BUTTONS.OWNER_REPORTS }
      ],
      [
        { text: BUTTONS.FEATURE_SUGGESTIONS }
      ],
      [
        { text: BUTTONS.WEBHOOK_FAILED }
      ],
      [
        { text: BUTTONS.REQUIRED_CHANNELS }
      ],
      [
        { text: BUTTONS.MANAGER_PANEL }
      ],
      [
        { text: BUTTONS.BROADCAST },
        { text: BUTTONS.SETTINGS }
      ]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

// منوی مدیریت عضویت اجباری
function requiredChannelsMenu() {
  return {
    keyboard: [
      [
        { text: BUTTONS.ADD_REQUIRED_CHANNEL },
        { text: BUTTONS.LIST_REQUIRED_CHANNELS }
      ],
      [
        { text: BUTTONS.REMOVE_REQUIRED_CHANNEL }
      ],
      [
        { text: BUTTONS.TOGGLE_REQUIRED_CHANNELS }
      ],
      [
        { text: BUTTONS.BACK },
        { text: BUTTONS.CANCEL }
      ]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

/*
 * کیبورد شیشه‌ای عضویت اجباری
 *
 * برای هر کانال یک دکمه URL ساخته می‌شود.
 * دکمه بررسی عضویت نیز callback دارد.
 */
function membershipInlineMenu(channels) {
  const inlineKeyboard = [];

  for (const channel of channels) {
    inlineKeyboard.push([
      {
        text: `📢 ${channel.title || "عضویت در کانال"}`,
        url: channel.invite_link
      }
    ]);
  }

  inlineKeyboard.push([
    {
      text: "✅ بررسی عضویت",
      callback_data: MEMBERSHIP_CALLBACK
    }
  ]);

  return {
    inline_keyboard: inlineKeyboard
  };
}

// کیبورد تأیید حذف مدیر
function deleteConfirmMenu() {
  return {
    keyboard: [
      [
        { text: BUTTONS.CONFIRM_DELETE }
      ],
      [
        { text: BUTTONS.CANCEL }
      ]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

// کیبورد آزمایشی مدیر
function managerTestMenu() {
  return {
    keyboard: [
      [
        { text: BUTTONS.BUY },
        { text: BUTTONS.RENEW }
      ],
      [
        { text: BUTTONS.HELP }
      ],
      [
        { text: BUTTONS.BACK }
      ]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

// منوی کامل دستیار روزانه برای مدیر و معلمی که حساب سایت را به بله متصل کرده‌اند.
function dailyAssistantMenu(role = "admin", purchaseState = {}) {
  const keyboard = [
    [{ text: BUTTONS.DAILY_WORKSPACE }, { text: BUTTONS.DAILY_CALENDAR }],
    [{ text: BUTTONS.DAILY_TASKS }, { text: BUTTONS.DAILY_SCHEDULE }],
    [{ text: BUTTONS.DAILY_REPORTS }, { text: BUTTONS.DAILY_SETTINGS }],
    [{ text: BUTTONS.DAILY_ANNOUNCEMENTS }, { text: BUTTONS.DAILY_LINK }],
    ...(role === "admin" ? [[{ text: BUTTONS.MANAGE_TEACHERS }]] : []),
    [{ text: BUTTONS.DAILY_HELP }],
    // دکمه‌های اتصال همیشه در کیبورد اصلی باقی می‌مانند تا کاربر بتواند
    // نقش دوم را هم وصل کند؛ اتصال نقش موجود قطع نخواهد شد.
    [{ text: BUTTONS.CONNECT_ADMIN }],
    [{ text: BUTTONS.CONNECT_TEACHER }],
    // انتخاب نقش فعال برای حساب‌هایی که هر دو نقش را متصل کرده‌اند.
    [{ text: BUTTONS.SELECT_ADMIN_ROLE }, { text: BUTTONS.SELECT_TEACHER_ROLE }],
    ...purchaseActionRows(purchaseState)
  ];
  if (role === "teacher") {
    // سطح دسترسی هر عملیات در سرویس‌های اصلی کنترل می‌شود.
  }
  return { keyboard, resize_keyboard: true, is_persistent: true };
}

function dailySubMenu(role = "admin") {
  return {
    keyboard: [
      [{ text: BUTTONS.DAILY_BACK }],
      [{ text: BUTTONS.DAILY_HELP }]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

const DAILY_MENU_BUTTONS = new Set([
  BUTTONS.DAILY_WORKSPACE, BUTTONS.DAILY_CALENDAR,
  BUTTONS.DAILY_CALENDAR_WEEK, BUTTONS.DAILY_CALENDAR_MONTH, BUTTONS.DAILY_TASKS,
  BUTTONS.DAILY_SCHEDULE, BUTTONS.DAILY_REPORTS, BUTTONS.DAILY_SETTINGS,
  BUTTONS.DAILY_ANNOUNCEMENTS, BUTTONS.DAILY_LINK, BUTTONS.DAILY_HELP,
  BUTTONS.DAILY_ADD_TASK, BUTTONS.DAILY_ADD_EVENT,
  BUTTONS.DAILY_SEND_ANNOUNCEMENT, BUTTONS.MANAGE_TEACHERS,
  BUTTONS.ADD_TEACHER, BUTTONS.LIST_TEACHERS, BUTTONS.DISABLE_TEACHER,
  BUTTONS.ENABLE_TEACHER, BUTTONS.TEACHER_MENU_BACK,
  BUTTONS.DAILY_TOGGLE_MORNING,
  BUTTONS.DAILY_TOGGLE_REMINDER, BUTTONS.DAILY_TOGGLE_EVENING,
  BUTTONS.DAILY_TOGGLE_ATTENDANCE, BUTTONS.DAILY_BACK
]);

function todayIso() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function formatPersianDate(value) {
  const date = new Date(`${String(value).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return String(value || "تاریخ نامشخص");
  return date.toLocaleDateString("fa-IR-u-ca-persian", {
    timeZone: "Asia/Tehran",
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric"
  });
}

function persianWeekday(day) {
  return ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"][Number(day)] || "نامشخص";
}

function formatDateTime(value) {
  if (!value) return "ثبت نشده";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("fa-IR", { timeZone: "Asia/Tehran", dateStyle: "short", timeStyle: "short" });
}

async function getBaleLinkedActors(pool, baleUserId) {
  const result = await pool.query(
    `SELECT school_id AS "schoolId", user_id AS "userId", role
       FROM bale_account_links
      WHERE bale_user_id=$1
        AND (
          (role='admin' AND EXISTS (
            SELECT 1 FROM admins a
             WHERE a.id::text = bale_account_links.user_id
               AND a.id = bale_account_links.school_id
          ))
          OR
          (role='teacher' AND EXISTS (
            SELECT 1 FROM teachers t
             WHERE t.id::text = bale_account_links.user_id
               AND t.admin_id = bale_account_links.school_id
               AND COALESCE(t.is_active, TRUE)=TRUE
          ))
        )
      ORDER BY CASE WHEN role='admin' THEN 0 ELSE 1 END, school_id, user_id`,
    [String(baleUserId)]
  );
  return result.rows
    .filter(row => ["admin", "teacher"].includes(String(row.role).toLowerCase()))
    .map(row => ({ schoolId: String(row.schoolId), userId: String(row.userId), role: String(row.role).toLowerCase() }));
}

async function getActiveBaleActor(pool, baleUserId, actors) {
  if (!actors.length) return null;
  const selected = await pool.query(
    `SELECT role, school_id AS "schoolId", user_id AS "userId"
       FROM bale_user_active_roles WHERE bale_user_id=$1 LIMIT 1`,
    [String(baleUserId)]
  );
  if (selected.rows.length) {
    const row = selected.rows[0];
    const match = actors.find(actor => actor.role === row.role && actor.schoolId === String(row.schoolId) && actor.userId === String(row.userId));
    if (match) return match;
  }
  return actors[0];
}

async function setActiveBaleActor(pool, baleUserId, actor) {
  await pool.query(
    `INSERT INTO bale_user_active_roles (bale_user_id, school_id, user_id, role, updated_at)
     VALUES ($1,$2,$3,$4,NOW())
     ON CONFLICT (bale_user_id) DO UPDATE SET
       school_id=EXCLUDED.school_id, user_id=EXCLUDED.user_id,
       role=EXCLUDED.role, updated_at=NOW()`,
    [String(baleUserId), actor.schoolId, actor.userId, actor.role]
  );
}

async function showDailyWorkspace(pool, token, userId, actor) {
  const [workspace, dashboard, summary] = await Promise.all([
    getDailyWorkspace(pool, actor),
    getDailyDashboard(pool, actor),
    getSmartDailySummary(pool, actor)
  ]);
  const pending = Number(dashboard.tasks?.pending || 0);
  const unread = Number(dashboard.notifications?.unread || 0);
  const schedule = (workspace.schedule || []).slice(0, 8).map(item =>
    `• ${item.starts_at} تا ${item.ends_at} | ${item.subject || item.title} | ${item.class_name}`
  ).join("\n") || "برای امروز برنامه کلاسی ثبت نشده است.";
  const attendance = (workspace.attendance || []).filter(item => item.attendance_pending);
  const insights = (summary.insights || []).map(item => `• ${item.title}: ${item.message}`).join("\n") || "موردی ثبت نشده است.";
  return sendMessage(token, userId,
    `🗂 میز کار روزانه\nتاریخ: ${workspace.date}\n\n` +
    `📌 وظایف باز امروز: ${pending}\n🔔 اعلان‌های خوانده‌نشده: ${unread}\n` +
    `📝 کلاس‌های دارای حضور و غیاب ناقص: ${attendance.length}\n\n` +
    `📚 برنامه امروز:\n${schedule}\n\n` +
    `💡 جمع‌بندی هوشمند:\n${insights}`,
    dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
}

async function showDailyTasks(pool, token, userId, actor) {
  const tasks = await getDailyTasks(pool, actor, { date: todayIso() });
  const lines = tasks.slice(0, 20).map(task =>
    `${task.status === "completed" ? "✅" : "⏳"} #${task.id} ${task.title}${task.description ? `\n   ${task.description}` : ""}${task.status === "pending" ? `\n   تکمیل: /daily_done_${task.id}` : ""}`
  );
  return sendMessage(token, userId,
    `📌 وظایف امروز\n\n${lines.join("\n\n") || "برای امروز وظیفه‌ای ثبت نشده است."}\n\nبرای ثبت وظیفه جدید، دکمه «ثبت وظیفه» را بزنید.`,
    { keyboard: [[{ text: BUTTONS.DAILY_ADD_TASK }], [{ text: BUTTONS.DAILY_BACK }]], resize_keyboard: true, is_persistent: true });
}

async function showDailyCalendar(pool, token, userId, actor) {
  const today = todayIso();
  const events = await getCalendarEvents(pool, actor, { from: today, to: today });
  const lines = events.map(event =>
    `• ${formatDateTime(event.starts_at)} | ${event.title}${event.class_name ? ` (${event.class_name})` : ""}${event.description ? `\n  ${event.description}` : ""}`
  );
  const keyboard = {
    keyboard: [
      [{ text: BUTTONS.DAILY_CALENDAR_WEEK }],
      [{ text: BUTTONS.DAILY_CALENDAR_MONTH }],
      ...(actor.role === "admin" ? [[{ text: BUTTONS.DAILY_ADD_EVENT }]] : []),
      [{ text: BUTTONS.DAILY_BACK }]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
  return sendMessage(token, userId,
    `🗓 تقویم مدرسه\nامروز: ${formatPersianDate(today)}\nتاریخ میلادی: ${today}\n\n` +
    `🎉 مناسبت‌ها و رویدادهای امروز:\n${lines.join("\n\n") || "برای امروز مناسبتی در تقویم مدرسه ثبت نشده است."}`,
    keyboard);
}

async function showRecentCalendarEvents(pool, token, userId, actor, period) {
  const today = todayIso();
  const fromDate = new Date(`${today}T12:00:00Z`);
  const days = period === "week" ? 6 : 29;
  fromDate.setUTCDate(fromDate.getUTCDate() - days);
  const from = fromDate.toISOString().slice(0, 10);
  const events = await getCalendarEvents(pool, actor, { from, to: today });
  const label = period === "week" ? "هفته اخیر" : "ماه اخیر";
  const lines = events.map(event => {
    const eventDate = new Date(event.starts_at).toLocaleDateString("fa-IR-u-ca-persian", {
      timeZone: "Asia/Tehran", year: "numeric", month: "long", day: "numeric"
    });
    return `• ${eventDate} | ${formatDateTime(event.starts_at)} | ${event.title}${event.class_name ? ` (${event.class_name})` : ""}${event.description ? `\n  ${event.description}` : ""}`;
  });
  const keyboard = {
    keyboard: [
      [{ text: BUTTONS.DAILY_CALENDAR }],
      [{ text: BUTTONS.DAILY_CALENDAR_WEEK }],
      [{ text: BUTTONS.DAILY_CALENDAR_MONTH }],
      ...(actor.role === "admin" ? [[{ text: BUTTONS.DAILY_ADD_EVENT }]] : []),
      [{ text: BUTTONS.DAILY_BACK }]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
  return sendMessage(token, userId,
    `🗓 مناسبت‌ها و رویدادهای ${label}\nاز ${formatPersianDate(from)} تا ${formatPersianDate(today)}\n\n` +
    `${lines.join("\n\n") || `در ${label} رویدادی در تقویم مدرسه ثبت نشده است.`}`,
    keyboard);
}

async function showDailySchedule(pool, token, userId, actor) {
  const weekday = new Date(`${todayIso()}T00:00:00Z`).getUTCDay();
  const rows = await getClassSchedule(pool, actor, { weekday });
  const lines = rows.map(row =>
    `• ${row.starts_at} تا ${row.ends_at} | ${row.subject || row.title}\n  کلاس: ${row.class_name}${row.room ? ` | اتاق: ${row.room}` : ""}${actor.role === "admin" ? ` | معلم: ${row.teacher_name}` : ""}`
  );
  return sendMessage(token, userId,
    `📚 برنامه کلاسی امروز (${persianWeekday(weekday)})\n\n${lines.join("\n\n") || "برای امروز برنامه‌ای ثبت نشده است."}`,
    dailySubMenu(actor.role));
}

async function showDailyReports(pool, token, userId, actor) {
  const report = await getSchoolReport(pool, actor, { period: "daily" });
  let message = `📊 گزارش روزانه\nاز ${report.from} تا ${report.to}\n\n` +
    `🏫 تعداد کلاس‌ها: ${report.overview.classes}\n👨‍🎓 تعداد دانش‌آموزان: ${report.overview.students}\n` +
    `📝 رکوردهای حضور و غیاب: ${report.overview.attendanceRecords}\n` +
    `📈 نرخ حضور ثبت‌شده: ${report.overview.attendanceRate == null ? "اطلاعات کافی نیست" : `${report.overview.attendanceRate}%`}\n` +
    `📚 تکالیف ایجادشده: ${report.overview.assignmentsCreated}\n` +
    `⭐ میانگین نمرات: ${report.overview.averageGrade == null ? "اطلاعات کافی نیست" : report.overview.averageGrade}`;
  if (actor.role === "admin") {
    const performance = await getTeacherPerformanceReport(pool, actor, { period: "monthly" });
    const teachers = performance.teachers.slice(0, 10).map(item =>
      `• ${item.teacher_name}: ${item.classes_count} کلاس، ${item.students_count} دانش‌آموز، ${item.daily_activities} فعالیت`
    ).join("\n");
    message += `\n\n👩‍🏫 عملکرد معلمان در ماه جاری:\n${teachers || "اطلاعاتی ثبت نشده است."}`;
  }
  return sendMessage(token, userId, message, dailySubMenu(actor.role));
}

async function showDailySettings(pool, token, userId, actor) {
  const prefs = await getUserPreferences(pool, actor);
  let message = `⚙️ تنظیمات دستیار روزانه\n\n` +
    `🌅 خلاصه صبح: ${prefs.morning_enabled ? "روشن" : "خاموش"} (${String(prefs.morning_time).slice(0,5)})\n` +
    `⏰ یادآوری‌ها: ${prefs.reminder_enabled ? "روشن" : "خاموش"} (${String(prefs.reminder_time).slice(0,5)})\n` +
    `🌙 خلاصه پایان روز: ${prefs.evening_enabled ? "روشن" : "خاموش"} (${String(prefs.evening_time).slice(0,5)})\n` +
    `🌍 منطقه زمانی: ${prefs.timezone}`;
  const keyboard = [
    [{ text: BUTTONS.DAILY_TOGGLE_MORNING }],
    [{ text: BUTTONS.DAILY_TOGGLE_REMINDER }],
    [{ text: BUTTONS.DAILY_TOGGLE_EVENING }]
  ];
  if (actor.role === "teacher") {
    const attendance = await getAttendanceReminderSettings(pool, actor);
    message += `\n\n📝 یادآور حضور و غیاب: ${attendance.enabled ? "روشن" : "خاموش"} (${String(attendance.reminder_time).slice(0,5)})`;
    keyboard.push([{ text: BUTTONS.DAILY_TOGGLE_ATTENDANCE }]);
  }
  keyboard.push([{ text: BUTTONS.DAILY_BACK }]);
  return sendMessage(token, userId, message, { keyboard, resize_keyboard: true, is_persistent: true });
}

async function showDailyAnnouncements(pool, token, userId, actor) {
  const notifications = await getNotifications(pool, actor, { limit: 15 });
  const lines = notifications.map(item =>
    `${item.read_at ? "📖 خوانده‌شده" : "🔔 خوانده‌نشده"} #${item.id} ${item.title}\n${item.message}${item.read_at ? "" : `\nبرای ثبت مطالعه: /daily_read_${item.id}`}`
  );
  const keyboard = actor.role === "admin"
    ? { keyboard: [[{ text: BUTTONS.DAILY_SEND_ANNOUNCEMENT }], [{ text: BUTTONS.DAILY_BACK }]], resize_keyboard: true, is_persistent: true }
    : dailySubMenu(actor.role);
  return sendMessage(token, userId,
    `📣 اعلام‌ها و اعلان‌های مدرسه\n\n${lines.join("\n\n") || "اعلان ارسال‌شده‌ای برای نمایش وجود ندارد."}`,
    keyboard);
}

function teacherManagementMenu() {
  return {
    keyboard: [
      [{ text: BUTTONS.ADD_TEACHER }],
      [{ text: BUTTONS.LIST_TEACHERS }],
      [{ text: BUTTONS.DISABLE_TEACHER }, { text: BUTTONS.ENABLE_TEACHER }],
      [{ text: BUTTONS.TEACHER_MENU_BACK }]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

async function showManagedTeachers(pool, token, userId, actor) {
  if (actor.role !== "admin") return sendMessage(token, userId, "این بخش فقط برای مدیر مدرسه فعال است.");
  const result = await pool.query(
    `SELECT t.id,t.display_name,t.username,t.phone,t.is_active,
       COALESCE(array_agg(c.name ORDER BY c.name) FILTER (WHERE c.id IS NOT NULL), ARRAY[]::text[]) AS classes
     FROM teachers t LEFT JOIN classes c ON c.teacher_id=t.id
     WHERE t.admin_id=$1 GROUP BY t.id ORDER BY t.id DESC`,
    [actor.schoolId]
  );
  const lines = result.rows.map(teacher =>
    `👨‍🏫 #${teacher.id} ${teacher.display_name || teacher.username}\n` +
    `نام کاربری: ${teacher.username} | وضعیت: ${teacher.is_active === false ? "غیرفعال" : "فعال"}\n` +
    `تلفن: ${teacher.phone || "ثبت نشده"}\n` +
    `کلاس‌ها: ${(teacher.classes || []).join("، ") || "بدون کلاس"}\n` +
    `غیرفعال: /disableteacher_${teacher.id} | فعال: /enableteacher_${teacher.id}`
  );
  return sendMessage(token, userId,
    `📋 فهرست معلمان مدرسه\n\n${lines.join("\n\n────────────\n\n") || "هنوز معلمی ثبت نشده است."}`,
    teacherManagementMenu());
}

async function updateManagedTeacherStatus(pool, token, userId, actor, teacherId, active) {
  if (actor.role !== "admin") return sendMessage(token, userId, "فقط مدیر مدرسه اجازه تغییر وضعیت معلم را دارد.");
  const result = await pool.query(
    `UPDATE teachers SET is_active=$1 WHERE id=$2 AND admin_id=$3
     RETURNING id,username,display_name`,
    [active, teacherId, actor.schoolId]
  );
  if (!result.rows.length) return sendMessage(token, userId, "معلم پیدا نشد یا متعلق به مدرسه شما نیست.", teacherManagementMenu());

  // اعلان‌های زمان‌بندی‌شده معلم غیرفعال نباید پس از غیرفعال‌سازی به بله ارسال شوند.
  if (!active) {
    await pool.query(
      `UPDATE bale_notifications
          SET status='cancelled', processing_at=NULL
        WHERE school_id=$1 AND user_id=$2 AND role='teacher'
          AND (status='pending' OR (status='failed' AND processing_at IS NOT NULL))`,
      [actor.schoolId, String(teacherId)]
    );
  }

  await pool.query(
    `INSERT INTO bale_teacher_management_logs(admin_id,teacher_id,performed_by_bale_user_id,action,details)
     VALUES($1,$2,$3,$4,$5::jsonb)`,
    [actor.schoolId, teacherId, userId, active ? "activate" : "deactivate", JSON.stringify({ username: result.rows[0].username })]
  );
  return sendMessage(token, userId,
    `✅ حساب معلم ${result.rows[0].display_name || result.rows[0].username} ${active ? "فعال" : "غیرفعال"} شد.`,
    teacherManagementMenu());
}

async function handleDailyAssistantState(pool, token, userId, actor, message, state) {
  const text = String(message.text || "").trim();
  const data = state.data || {};

  if (state.state === "daily_teacher_add_name") {
    if (actor.role !== "admin") { await clearState(pool, userId); return sendMessage(token, userId, "فقط مدیر مدرسه می‌تواند معلم اضافه کند."); }
    if (text.length < 2 || text.length > 100) return sendMessage(token, userId, "نام و نام خانوادگی باید بین ۲ تا ۱۰۰ کاراکتر باشد. دوباره وارد کنید:");
    await setState(pool, userId, "daily_teacher_add_username", { displayName: text });
    return sendMessage(token, userId, "نام کاربری معلم را وارد کنید (۳ تا ۵۰ کاراکتر):");
  }

  if (state.state === "daily_teacher_add_username") {
    const username = text.replace(/^@/, "").toLowerCase();
    if (!/^[\p{L}\p{N}_.-]{3,50}$/u.test(username)) return sendMessage(token, userId, "نام کاربری معتبر نیست. دوباره وارد کنید:");
    const exists = await pool.query("SELECT id FROM teachers WHERE admin_id=$1 AND username=$2", [actor.schoolId, username]);
    if (exists.rows.length) return sendMessage(token, userId, "این نام کاربری در مدرسه شما تکراری است. نام دیگری وارد کنید:");
    await setState(pool, userId, "daily_teacher_add_phone", { ...data, username });
    return sendMessage(token, userId, "شماره تماس معلم را وارد کنید؛ در صورت نداشتن شماره، فقط - بفرستید:");
  }

  if (state.state === "daily_teacher_add_phone") {
    const phone = text === "-" ? "" : text;
    if (phone && !/^[+0-9۰-۹٠-٩()\-\s]{7,24}$/.test(phone)) return sendMessage(token, userId, "شماره تماس معتبر نیست. دوباره وارد کنید یا - بفرستید:");
    const classes = await pool.query(
      `SELECT c.id,c.name,t.username AS current_teacher
       FROM classes c JOIN teachers t ON t.id=c.teacher_id
       WHERE t.admin_id=$1 ORDER BY c.name`, [actor.schoolId]
    );
    const classLines = classes.rows.map(item => `#${item.id} ${item.name} (معلم فعلی: ${item.current_teacher})`).join("\n");
    await setState(pool, userId, "daily_teacher_add_classes", { ...data, phone });
    return sendMessage(token, userId,
      `شناسه کلاس‌هایی را که باید به این معلم واگذار شوند با کاما جدا کنید؛ برای مثال: 2,5\n` +
      `توجه: واگذاری کلاس، آن را از معلم قبلی می‌گیرد. برای ثبت معلم بدون کلاس، - بفرستید.\n\n` +
      `${classLines || "در حال حاضر کلاسی در مدرسه ثبت نشده است."}`);
  }

  if (state.state === "daily_teacher_add_classes") {
    if (actor.role !== "admin") { await clearState(pool, userId); return sendMessage(token, userId, "فقط مدیر مدرسه می‌تواند معلم اضافه کند."); }
    let classIds = [];
    if (text !== "-") {
      classIds = [...new Set(normalizeDigits(text).split(/[،,\s]+/).filter(Boolean).map(Number))];
      if (!classIds.length || classIds.some(id => !Number.isSafeInteger(id) || id < 1)) return sendMessage(token, userId, "شناسه کلاس‌ها معتبر نیست. نمونه: 2,5 یا - برای بدون کلاس.");
      const valid = await pool.query(
        `SELECT c.id FROM classes c JOIN teachers t ON t.id=c.teacher_id
         WHERE t.admin_id=$1 AND c.id=ANY($2::int[])`, [actor.schoolId, classIds]
      );
      if (valid.rows.length !== classIds.length) return sendMessage(token, userId, "یک یا چند شناسه کلاس متعلق به مدرسه شما نیست. دوباره شناسه‌ها را بررسی کنید:");
    }
    const client = await pool.connect();
    let teacher;
    const temporaryPassword = crypto.randomBytes(6).toString("base64url");
    try {
      await client.query("BEGIN");
      const adminResult = await client.query("SELECT school_name FROM admins WHERE id=$1", [actor.schoolId]);
      if (!adminResult.rows.length) throw new Error("مدرسه پیدا نشد.");
      const passwordHash = await bcrypt.hash(temporaryPassword, 10);
      const created = await client.query(
        `INSERT INTO teachers(admin_id,username,password,school_name,display_name,phone,is_active,password_encrypted,must_change_password,password_last_changed)
         VALUES($1,$2,$3,$4,$5,$6,true,$7,false,NOW()) RETURNING id,username,display_name`,
        [actor.schoolId, data.username, passwordHash, adminResult.rows[0].school_name, data.displayName, data.phone, encryptStoredPassword(temporaryPassword)]
      );
      teacher = created.rows[0];
      if (classIds.length) {
        await client.query("UPDATE classes SET teacher_id=$1 WHERE id=ANY($2::int[])", [teacher.id, classIds]);
      }
      await client.query(
        `INSERT INTO bale_teacher_management_logs(admin_id,teacher_id,performed_by_bale_user_id,action,details)
         VALUES($1,$2,$3,'create',$4::jsonb)`,
        [actor.schoolId, teacher.id, userId, JSON.stringify({ username: data.username, displayName: data.displayName, phone: data.phone, classIds })]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      if (error?.code === "23505") return sendMessage(token, userId, "این نام کاربری قبلاً ثبت شده است. عملیات را دوباره با نام دیگری انجام دهید.", teacherManagementMenu());
      throw error;
    } finally {
      client.release();
    }
    await clearState(pool, userId);
    return sendMessage(token, userId,
      `✅ حساب معلم ساخته شد.\n\nنام: ${teacher.display_name}\nنام کاربری: ${teacher.username}\nرمز موقت: ${temporaryPassword}\nکلاس‌های واگذارشده: ${classIds.join("، ") || "ندارد"}\n\nاین اطلاعات را فقط به خود معلم تحویل دهید.`,
      teacherManagementMenu());
  }

  if (state.state === "daily_teacher_status_lookup") {
    if (actor.role !== "admin") { await clearState(pool, userId); return sendMessage(token, userId, "فقط مدیر مدرسه می‌تواند وضعیت معلم را تغییر دهد."); }
    const teacherLookup = normalizeDigits(text.trim().replace(/^@/, ""));
    const found = await pool.query(
      `SELECT id FROM teachers WHERE admin_id=$1 AND (id::text=$2 OR username=$2) LIMIT 1`,
      [actor.schoolId, teacherLookup]
    );
    if (!found.rows.length) return sendMessage(token, userId, "معلم با این شناسه یا نام کاربری پیدا نشد. دوباره وارد کنید:");
    await clearState(pool, userId);
    return updateManagedTeacherStatus(pool, token, userId, actor, found.rows[0].id, Boolean(data.active));
  }

  if (state.state === "daily_task_title") {
    if (!text || text.length > 180) return sendMessage(token, userId, "عنوان وظیفه را کوتاه‌تر و معتبر وارد کنید.");
    await setState(pool, userId, "daily_task_description", { title: text });
    return sendMessage(token, userId, "توضیحات وظیفه را وارد کنید؛ اگر توضیحی ندارد، فقط - بفرستید.");
  }
  if (state.state === "daily_task_description") {
    const task = await createDailyTask(pool, actor, {
      title: data.title, description: text === "-" ? "" : text, dueDate: todayIso()
    });
    await clearState(pool, userId);
    return sendMessage(token, userId, `✅ وظیفه «${task.title}» با شناسه ${task.id} ثبت شد.`, dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
  }
  if (state.state === "daily_announcement_title") {
    if (actor.role !== "admin") { await clearState(pool, userId); return sendMessage(token, userId, "ارسال اعلام همگانی فقط برای مدیر مجاز است.", dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId))); }
    if (!text || text.length > 180) return sendMessage(token, userId, "عنوان اعلام را معتبر وارد کنید.");
    await setState(pool, userId, "daily_announcement_message", { title: text });
    return sendMessage(token, userId, "متن اعلام مدرسه را وارد کنید:");
  }
  if (state.state === "daily_announcement_message") {
    const result = await broadcastSchoolNotification(pool, actor, { title: data.title, message: text, includeAdmin: true });
    await clearState(pool, userId);
    return sendMessage(token, userId, `✅ اعلام مدرسه ثبت شد و برای ${result.recipients} معلم در صف اعلان قرار گرفت.`, dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
  }
  if (state.state === "daily_event_title") {
    if (actor.role !== "admin") { await clearState(pool, userId); return sendMessage(token, userId, "ثبت رویداد تقویم فقط برای مدیر مجاز است.", dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId))); }
    if (!text || text.length > 180) return sendMessage(token, userId, "عنوان رویداد را معتبر وارد کنید.");
    await setState(pool, userId, "daily_event_datetime", { title: text });
    return sendMessage(token, userId, "تاریخ و ساعت شروع را به شکل زیر وارد کنید:\n2026-12-10 09:30");
  }
  if (state.state === "daily_event_datetime") {
    const match = text.match(/^(\d{4}-\d{2}-\d{2})\s+([0-2]\d:[0-5]\d)$/);
    if (!match) return sendMessage(token, userId, "قالب تاریخ یا ساعت درست نیست. نمونه: 2026-12-10 09:30");
    const startsAt = new Date(`${match[1]}T${match[2]}:00+03:30`);
    if (Number.isNaN(startsAt.getTime()) || startsAt <= new Date()) return sendMessage(token, userId, "زمان رویداد باید معتبر و در آینده باشد.");
    const event = await saveCalendarEvent(pool, actor, { title: data.title, startsAt: startsAt.toISOString(), visibility: "school" });
    await clearState(pool, userId);
    return sendMessage(token, userId, `✅ رویداد «${event.title}» در تقویم مدرسه ثبت شد.`, dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
  }
  return false;
}

async function handleDailyAssistantMenu(pool, token, userId, actor, text, message, state) {
  if (text === "/cancel" || text === BUTTONS.CANCEL || text === BUTTONS.DAILY_BACK) {
    await clearState(pool, userId);
    return sendMessage(token, userId, "به منوی دستیار روزانه برگشتید.", dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
  }
  if (state?.state?.startsWith("daily_")) {
    return handleDailyAssistantState(pool, token, userId, actor, message, state);
  }
  if (text === "/start") {
    await clearState(pool, userId);
    return sendMessage(token, userId,
      `🎓 دستیار روزانه مدرسه\nنقش متصل‌شده: ${actor.role === "admin" ? "مدیر" : "معلم"}\nاز منوی زیر استفاده کنید.`,
      dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
  }
  if (text === BUTTONS.MANAGE_TEACHERS) {
    if (actor.role !== "admin") return sendMessage(token, userId, "این بخش فقط برای مدیر مدرسه فعال است.", dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
    return sendMessage(token, userId, "👨‍🏫 مدیریت معلمان مدرسه\n\nاز گزینه‌های زیر برای افزودن، مشاهده یا تغییر وضعیت معلمان استفاده کنید.", teacherManagementMenu());
  }
  if (text === BUTTONS.TEACHER_MENU_BACK) return sendMessage(token, userId, "به منوی دستیار روزانه برگشتید.", dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
  if (text === BUTTONS.ADD_TEACHER) {
    if (actor.role !== "admin") return sendMessage(token, userId, "فقط مدیر مدرسه می‌تواند معلم اضافه کند.");
    await setState(pool, userId, "daily_teacher_add_name", {});
    return sendMessage(token, userId, "نام و نام خانوادگی معلم جدید را وارد کنید:");
  }
  if (text === BUTTONS.LIST_TEACHERS) return showManagedTeachers(pool, token, userId, actor);
  if (text === BUTTONS.DISABLE_TEACHER || text === BUTTONS.ENABLE_TEACHER) {
    if (actor.role !== "admin") return sendMessage(token, userId, "فقط مدیر مدرسه می‌تواند وضعیت معلم را تغییر دهد.");
    const active = text === BUTTONS.ENABLE_TEACHER;
    await setState(pool, userId, "daily_teacher_status_lookup", { active });
    return sendMessage(token, userId, `شناسه یا نام کاربری معلمی را که می‌خواهید ${active ? "فعال" : "غیرفعال"} کنید وارد کنید:`, teacherManagementMenu());
  }
  const disableTeacherMatch = text.match(/^\/disableteacher_(\d+)$/);
  if (disableTeacherMatch) return updateManagedTeacherStatus(pool, token, userId, actor, Number(disableTeacherMatch[1]), false);
  const enableTeacherMatch = text.match(/^\/enableteacher_(\d+)$/);
  if (enableTeacherMatch) return updateManagedTeacherStatus(pool, token, userId, actor, Number(enableTeacherMatch[1]), true);

  if (text === BUTTONS.DAILY_WORKSPACE) return showDailyWorkspace(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_CALENDAR) return showDailyCalendar(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_CALENDAR_WEEK) return showRecentCalendarEvents(pool, token, userId, actor, "week");
  if (text === BUTTONS.DAILY_CALENDAR_MONTH) return showRecentCalendarEvents(pool, token, userId, actor, "month");
  if (text === BUTTONS.DAILY_TASKS) return showDailyTasks(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_SCHEDULE) return showDailySchedule(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_REPORTS) return showDailyReports(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_SETTINGS) return showDailySettings(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_ANNOUNCEMENTS) return showDailyAnnouncements(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_LINK) {
    const result = await pool.query("SELECT updated_at FROM bale_account_links WHERE school_id=$1 AND user_id=$2 AND role=$3 LIMIT 1", [actor.schoolId, actor.userId, actor.role]);
    return sendMessage(token, userId,
      `🔗 اتصال بله فعال است.\nنقش: ${actor.role === "admin" ? "مدیر" : "معلم"}\nآخرین به‌روزرسانی اتصال: ${result.rows[0]?.updated_at ? formatDateTime(result.rows[0].updated_at) : "ثبت نشده"}\n\nبرای انتقال اتصال به حساب بله دیگر، ابتدا از پنل سایت کد اتصال تازه دریافت کنید.`,
      dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
  }
  if (text === BUTTONS.DAILY_HELP || text === "/dailyhelp") {
    return sendMessage(token, userId,
      "❔ راهنمای دستیار روزانه\n\n🗂 میز کار: خلاصه وضعیت امروز\n🗓 تقویم: رویدادهای مدرسه\n📌 وظایف: مشاهده و ثبت وظیفه\n📚 برنامه کلاسی: برنامه امروز\n📊 گزارش‌ها: گزارش روزانه و عملکرد معلمان\n⚙️ تنظیمات: خلاصه‌ها و یادآوری‌ها\n📣 اعلام‌ها: مشاهده اعلان‌ها و ارسال اعلام (مدیر)\n🔗 اتصال بله: وضعیت اتصال حساب\n\nبرای تکمیل وظیفه از دستور /daily_done_شناسه استفاده کنید.",
      dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
  }
  if (text === BUTTONS.DAILY_ADD_TASK) {
    await setState(pool, userId, "daily_task_title", {});
    return sendMessage(token, userId, "عنوان وظیفه جدید را وارد کنید:");
  }
  if (text === BUTTONS.DAILY_ADD_EVENT) {
    if (actor.role !== "admin") return sendMessage(token, userId, "ثبت رویداد تقویم فقط برای مدیر مجاز است.", dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
    await setState(pool, userId, "daily_event_title", {});
    return sendMessage(token, userId, "عنوان رویداد مدرسه را وارد کنید:");
  }
  if (text === BUTTONS.DAILY_SEND_ANNOUNCEMENT) {
    if (actor.role !== "admin") return sendMessage(token, userId, "ارسال اعلام همگانی فقط برای مدیر مجاز است.", dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
    await setState(pool, userId, "daily_announcement_title", {});
    return sendMessage(token, userId, "عنوان اعلام مدرسه را وارد کنید:");
  }
  if (text === BUTTONS.DAILY_TOGGLE_MORNING || text === BUTTONS.DAILY_TOGGLE_REMINDER || text === BUTTONS.DAILY_TOGGLE_EVENING) {
    const prefs = await getUserPreferences(pool, actor);
    const key = text === BUTTONS.DAILY_TOGGLE_MORNING ? "morning_enabled" : text === BUTTONS.DAILY_TOGGLE_REMINDER ? "reminder_enabled" : "evening_enabled";
    const updated = await updateUserPreferences(pool, actor, { [key]: !prefs[key] });
    await showDailySettings(pool, token, userId, actor);
    return sendMessage(token, userId, `✅ تنظیم ${key === "morning_enabled" ? "خلاصه صبح" : key === "reminder_enabled" ? "یادآوری‌ها" : "خلاصه پایان روز"} ${updated[key] ? "روشن" : "خاموش"} شد.`);
  }
  if (text === BUTTONS.DAILY_TOGGLE_ATTENDANCE) {
    if (actor.role !== "teacher") return sendMessage(token, userId, "این یادآور مخصوص معلمان است.", dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
    const settings = await getAttendanceReminderSettings(pool, actor);
    const updated = await updateAttendanceReminderSettings(pool, actor, { enabled: !settings.enabled, reminderTime: String(settings.reminder_time).slice(0,5), weekdays: settings.weekdays });
    return sendMessage(token, userId, `✅ یادآور حضور و غیاب ${updated.enabled ? "روشن" : "خاموش"} شد.`, dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
  }
  const readMatch = text.match(/^\/daily_read_(\d+)$/);
  if (readMatch) {
    const notification = await markNotificationRead(pool, actor, Number(readMatch[1]));
    return sendMessage(token, userId,
      `✅ اعلان «${notification.title}» به‌عنوان خوانده‌شده ثبت شد.`,
      dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
  }

  const doneMatch = text.match(/^\/daily_done_(\d+)$/);
  if (doneMatch) {
    const task = await completeDailyTask(pool, actor, Number(doneMatch[1]));
    return sendMessage(token, userId, `✅ وظیفه شماره ${task.id} تکمیل شد.`, dailyAssistantMenu(actor.role, await getUserPurchaseState(pool, userId)));
  }
  return false;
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

    CREATE TABLE IF NOT EXISTS bale_webhook_updates (
      update_id BIGINT PRIMARY KEY,
      payload JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      locked_at TIMESTAMPTZ,
      processed_at TIMESTAMPTZ,
      last_error TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_bale_webhook_updates_queue
      ON bale_webhook_updates (status, next_attempt_at, received_at);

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

    CREATE TABLE IF NOT EXISTS bale_required_channels (
      id BIGSERIAL PRIMARY KEY,
      channel_id TEXT UNIQUE NOT NULL,
      invite_link TEXT NOT NULL,
      title TEXT DEFAULT '',
      active BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS bale_bot_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT NOW()
    );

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
      bale_user_id TEXT NOT NULL,
      bale_chat_id TEXT NOT NULL,
      linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (school_id, user_id, role)
    );

    ALTER TABLE bale_account_links
      DROP CONSTRAINT IF EXISTS bale_account_links_bale_user_id_key;

    CREATE INDEX IF NOT EXISTS idx_bale_account_links_bale_user
      ON bale_account_links (bale_user_id);

    CREATE TABLE IF NOT EXISTS bale_user_active_roles (
      bale_user_id TEXT PRIMARY KEY,
      school_id BIGINT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','teacher')),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS bale_user_reports (
      id BIGSERIAL PRIMARY KEY,
      bale_user_id TEXT NOT NULL,
      category VARCHAR(30) NOT NULL,
      description TEXT NOT NULL,
      proposed_solution TEXT NOT NULL DEFAULT '',
      status VARCHAR(30) NOT NULL DEFAULT 'new',
      owner_reply TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      resolved_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_bale_user_reports_status_created
      ON bale_user_reports(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bale_user_reports_user
      ON bale_user_reports(bale_user_id, created_at DESC);

    INSERT INTO bale_bot_settings(setting_key, setting_value)
    VALUES('required_membership_enabled', 'true')
    ON CONFLICT(setting_key) DO NOTHING;
  `);
}

async function setState(pool, userId, state, data = {}) {
  await pool.query(
    `INSERT INTO bale_bot_states(user_id, state, data, updated_at)
     VALUES($1, $2, $3::jsonb, NOW())
     ON CONFLICT(user_id)
     DO UPDATE SET
       state = EXCLUDED.state,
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
     DO UPDATE SET
       first_name = EXCLUDED.first_name,
       username = EXCLUDED.username,
       last_seen = NOW()`,
    [
      String(user.id),
      user.first_name || "",
      user.username || ""
    ]
  );
}

// ---------------------------------------------
// مدیریت عضویت اجباری
// ---------------------------------------------

async function isRequiredMembershipEnabled(pool) {
  const result = await pool.query(
    `SELECT setting_value
     FROM bale_bot_settings
     WHERE setting_key = 'required_membership_enabled'`
  );

  return result.rows[0]?.setting_value !== "false";
}

async function getRequiredChannels(pool) {
  const result = await pool.query(
    `SELECT id, channel_id, invite_link, title, active
     FROM bale_required_channels
     WHERE active = TRUE
     ORDER BY id ASC`
  );

  return result.rows;
}

async function getAllRequiredChannels(pool) {
  const result = await pool.query(
    `SELECT id, channel_id, invite_link, title, active
     FROM bale_required_channels
     ORDER BY id ASC`
  );

  return result.rows;
}

async function checkUserMembership(pool, token, userId) {
  const enabled = await isRequiredMembershipEnabled(pool);

  if (!enabled) {
    return {
      allowed: true,
      disabled: true,
      missing: []
    };
  }

  const channels = await getRequiredChannels(pool);

  if (!channels.length) {
    return {
      allowed: true,
      disabled: false,
      missing: []
    };
  }

  const missing = [];

  for (const channel of channels) {
    try {
      const member = await baleRequest(
        token,
        "getChatMember",
        {
          chat_id: channel.channel_id,
          user_id: Number(userId)
        }
      );

      const status = member?.status;

      const isMember =
        status === "creator" ||
        status === "administrator" ||
        status === "member" ||
        (status === "restricted" && member?.is_member === true);

      if (!isMember) {
        missing.push(channel);
      }
    } catch (error) {
      console.error("Membership check failed:", {
        userId: String(userId),
        channelId: channel.channel_id,
        error: error.message
      });

      return {
        allowed: false,
        technicalError: true,
        error: error.message,
        missing: [channel]
      };
    }
  }

  return {
    allowed: missing.length === 0,
    disabled: false,
    missing
  };
}

async function showMembershipPrompt(
  pool,
  token,
  userId,
  options = {}
) {
  const channels = await getRequiredChannels(pool);

  if (!channels.length) {
    return sendMessage(
      token,
      userId,
      "در حال حاضر کانال اجباری فعالی ثبت نشده است.",
      mainMenu(await getUserPurchaseState(pool, userId))
    );
  }

  let message =
    "🔒 برای استفاده از قابلیت‌های ربات، ابتدا در کانال‌های زیر عضو شوید.\n\n";

  if (options.technicalError) {
    message +=
      "⚠️ در حال حاضر بررسی عضویت با خطا مواجه شده است. لطفاً کمی بعد دوباره امتحان کنید.\n\n";
  } else if (options.notMember) {
    message +=
      "❌ هنوز در تمام کانال‌های اجباری عضو نشده‌اید.\n\n";
  }

  message +=
    "ابتدا دکمه کانال را بزنید و عضو شوید؛ سپس دکمه «بررسی عضویت» را انتخاب کنید.";

  return sendMessage(
    token,
    userId,
    message,
    membershipInlineMenu(channels)
  );
}

async function handleMembershipCheck(pool, token, userId) {
  const result = await checkUserMembership(
    pool,
    token,
    userId
  );

  if (result.technicalError) {
    return showMembershipPrompt(
      pool,
      token,
      userId,
      { technicalError: true }
    );
  }

  if (!result.allowed) {
    return showMembershipPrompt(
      pool,
      token,
      userId,
      { notMember: true }
    );
  }

  await clearState(pool, userId);

  return sendMessage(
    token,
    userId,
    "✅ عضویت شما در تمام کانال‌ها تأیید شد.\n\nاکنون می‌توانید از امکانات ربات استفاده کنید.",
    mainMenu(await getUserPurchaseState(pool, userId))
  );
}

/*
 * پردازش دکمه شیشه‌ای «بررسی عضویت»
 */
async function handleMembershipCallback(pool, config, callbackQuery) {
  if (!callbackQuery?.id || !callbackQuery?.from) {
    return;
  }

  if (callbackQuery.data !== MEMBERSHIP_CALLBACK) {
    return;
  }

  const userId = String(callbackQuery.from.id);
  const chat = callbackQuery.message?.chat;

  // دکمه بررسی عضویت فقط در گفت‌وگوی خصوصی ربات معتبر است.
  if (!chat || chat.type !== "private") {
    try {
      await baleRequest(config.token, "answerCallbackQuery", {
        callback_query_id: callbackQuery.id,
        text: "این دکمه فقط در گفت‌وگوی خصوصی ربات قابل استفاده است.",
        show_alert: true
      });
    } catch (error) {
      console.error("Callback answer error:", error.message);
    }

    return;
  }

  // مالک از عضویت اجباری مستثنا است.
  if (userId === String(config.ownerId)) {
    try {
      await baleRequest(config.token, "answerCallbackQuery", {
        callback_query_id: callbackQuery.id,
        text: "حساب مالک نیازی به بررسی عضویت ندارد."
      });
    } catch (error) {
      console.error("Callback answer error:", error.message);
    }

    return;
  }

  try {
    await baleRequest(config.token, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: "در حال بررسی عضویت شما..."
    });
  } catch (error) {
    console.error("Callback answer error:", error.message);
  }

  await saveBotUser(pool, callbackQuery.from);

  return handleMembershipCheck(
    pool,
    config.token,
    userId
  );
}

// ---------------------------------------------
// فاکتور و درخواست پرداخت
// ---------------------------------------------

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

async function sendInvoiceToUser(pool, token, userId, requestId) {
  try {
    const template = await getInvoiceTemplate(pool);

    if (!template) {
      try {
        await sendMessage(
          token,
          userId,
          "هنوز فاکتور پرداخت توسط مالک ثبت نشده است."
        );
      } catch (notifyError) {
        console.error("Missing invoice template notice failed:", notifyError?.message || notifyError);
      }
      return false;
    }

    // وضعیت دریافت رسید پیش از ارسال فاکتور ثبت می‌شود تا پس از ارسال موفق،
    // کاربر حتی در صورت اختلال پیام توضیحی بتواند رسید را بفرستد.
    await setState(
      pool,
      userId,
      "waiting_receipt",
      { requestId }
    );

    console.log("Forwarding invoice to manager:", {
      userId: String(userId),
      sourceChatId: template.chat_id,
      messageId: template.message_id,
      requestId
    });

    await forwardMessage(
      token,
      String(userId),
      String(template.chat_id),
      template.message_id
    );
  } catch (error) {
    console.error("Invoice preparation or forwarding failed:", error?.message || error);

    await clearState(pool, userId).catch(clearError => {
      console.error("Failed to clear receipt state after invoice delivery failure:", clearError?.message || clearError);
    });

    try {
      await sendMessage(
        token,
        userId,
        "ارسال فاکتور با خطا مواجه شد. درخواست پرداخت ثبت نهایی نشده است."
      );
    } catch (notifyError) {
      console.error("Invoice failure notice could not be delivered:", notifyError?.message || notifyError);
    }

    return false;
  }

  // شکست پیام توضیحی نباید فاکتوری را که با موفقیت ارسال شده، ناموفق جلوه دهد.
  try {
    await sendMessage(
      token,
      userId,
      "فاکتور اشتراک به مبلغ " + PRICE_TOMAN.toLocaleString("en-US") + " تومان ارسال شد.\n\n" +
      "پس از پرداخت، تصویر یا فایل رسید را همین‌جا ارسال کنید."
    );
  } catch (error) {
    console.error("Invoice delivery confirmation message failed:", error?.message || error);
  }

  console.log("Invoice forwarded successfully:", requestId);
  return true;
}

async function sendTestInvoice(pool, token, ownerId) {
  const template = await getInvoiceTemplate(pool);

  if (!template) {
    return sendMessage(
      token,
      ownerId,
      "❌ هنوز فاکتوری ثبت نشده است.\n\n" +
      "ابتدا فاکتور پرداخت را از حساب مالک در گفت‌وگویی که ربات به آن دسترسی دارد ارسال کنید.",
      ownerMenu()
    );
  }

  try {
    await forwardMessage(
      token,
      String(ownerId),
      String(template.chat_id),
      template.message_id
    );

    await sendMessage(
      token,
      ownerId,
      "✅ فاکتور آزمایشی ارسال شد.\n\n" +
      "این آزمایش هیچ درخواست پرداخت یا اشتراک واقعی ایجاد نمی‌کند.",
      managerTestMenu()
    );
  } catch (error) {
    console.error("Owner test invoice error:", error);

    await sendMessage(
      token,
      ownerId,
      `❌ ارسال فاکتور آزمایشی ناموفق بود.\n\n${error.message}`,
      managerTestMenu()
    );
  }
}

async function createPaymentRequest(pool, token, userId, details) {
  const client = await pool.connect();
  let requestId = null;
  try {
    await client.query("BEGIN");
    if (details.requestType === "buy") {
      // قفل تراکنشی برای جلوگیری از ثبت دو درخواست خرید هم‌زمان برای یک شناسه بله.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [String(userId)]);
      const stateResult = await client.query(
        `SELECT
           EXISTS (SELECT 1 FROM bale_payment_requests
             WHERE bale_user_id=$1 AND request_type='buy'
               AND (status='approved' OR admin_id IS NOT NULL)) AS has_purchased,
           EXISTS (SELECT 1 FROM bale_payment_requests
             WHERE bale_user_id=$1 AND request_type='buy'
               AND status IN ('awaiting_receipt','pending_review')) AS purchase_pending`,
        [String(userId)]
      );
      const purchaseState = {
        hasPurchased: Boolean(stateResult.rows[0]?.has_purchased),
        purchasePending: Boolean(stateResult.rows[0]?.purchase_pending)
      };
      if (purchaseState.hasPurchased || purchaseState.purchasePending) {
        await client.query("ROLLBACK");
        const message = purchaseState.hasPurchased
          ? "این حساب قبلاً اشتراک خریداری کرده است. خرید جدید امکان‌پذیر نیست؛ فقط می‌توانید اشتراک را تمدید کنید."
          : "درخواست خرید قبلی شما هنوز در حال بررسی است. لطفاً تا مشخص‌شدن نتیجه منتظر بمانید.";
        return sendMessage(token, userId, message, mainMenu(purchaseState));
      }
    }

    const result = await client.query(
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
    requestId = result.rows[0].id;
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  return sendInvoiceToUser(pool, token, userId, requestId);
}

async function notifyOwnerAboutReceipt(pool, token, requestId, config) {
  const result = await pool.query(
    "SELECT * FROM bale_payment_requests WHERE id = $1",
    [requestId]
  );

  const request = result.rows[0];

  if (!request) return;

  const typeText =
    request.request_type === "buy"
      ? "خرید اشتراک"
      : "تمدید اشتراک";

  await sendMessage(
    token,
    config.ownerId,
    `📥 رسید پرداخت جدید\n\n` +
    `شماره درخواست: ${request.id}\n` +
    `نوع: ${typeText}\n` +
    `مدرسه: ${request.school_name}\n` +
    `نام کاربری: ${request.username || "ثبت نشده"}\n` +
    `مبلغ: ${PRICE_TOMAN.toLocaleString("en-US")} تومان\n\n` +
    `برای تأیید: /approve_${request.id}\n` +
    `برای رد: /reject_${request.id}`,
    ownerMenu()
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
      console.error("Receipt copy error:", error);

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
    return sendMessage(
      token,
      config.ownerId,
      `📭 ${title}\n\nدرخواستی وجود ندارد.`,
      ownerMenu()
    );
  }

  await sendMessage(token, config.ownerId, `📋 ${title}`);

  for (const item of result.rows) {
    await sendMessage(
      token,
      config.ownerId,
      `درخواست شماره ${item.id}\n` +
      `مدرسه: ${item.school_name}\n` +
      `نام کاربری: ${item.username || "—"}\n` +
      `مبلغ: ${Number(item.amount_toman).toLocaleString("en-US")} تومان\n` +
      `وضعیت: ${item.status}\n\n` +
      `/approve_${item.id} برای تأیید\n` +
      `/reject_${item.id} برای رد\n` +
      `/detail_${item.id} برای جزئیات`
    );
  }

  await sendMessage(
    token,
    config.ownerId,
    "منوی مالک:",
    ownerMenu()
  );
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
    return sendMessage(
      token,
      ownerId,
      "هنوز مدرسه‌ای ثبت نشده است.",
      ownerMenu()
    );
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

  await sendMessage(token, ownerId, "منوی مالک:", ownerMenu());
}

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
      "هنوز کاربری با ربات تعامل نکرده است.",
      ownerMenu()
    );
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

  await sendMessage(token, ownerId, "منوی مالک:", ownerMenu());
}

async function showSettings(pool, token, config) {
  const template = await getInvoiceTemplate(pool);
  const requiredEnabled = await isRequiredMembershipEnabled(pool);
  const channels = await getRequiredChannels(pool);

  await sendMessage(
    token,
    config.ownerId,
    `⚙️ تنظیمات ربات\n\n` +
    `مبلغ اشتراک: ${PRICE_TOMAN.toLocaleString("en-US")} تومان\n` +
    `فاکتور ذخیره‌شده: ${template ? "✅ موجود" : "❌ ثبت نشده"}\n` +
    `کانال گزارش: ${config.reportChannelId ? "✅ تنظیم شده" : "❌ تنظیم نشده"}\n` +
    `عضویت اجباری: ${requiredEnabled ? "✅ روشن" : "❌ خاموش"}\n` +
    `تعداد کانال‌های فعال: ${channels.length}\n\n` +
    "برای ثبت فاکتور، فاکتور را از حساب مالک برای ربات بفرستید.",
    ownerMenu()
  );
}

// ---------------------------------------------
// پنل مالک: مدیریت کانال‌های اجباری
// ---------------------------------------------

async function showRequiredChannelsPanel(pool, token, ownerId) {
  const enabled = await isRequiredMembershipEnabled(pool);
  const channels = await getAllRequiredChannels(pool);

  return sendMessage(
    token,
    ownerId,
    `📢 مدیریت عضویت اجباری\n\n` +
    `وضعیت کلی: ${enabled ? "✅ روشن" : "❌ خاموش"}\n` +
    `تعداد کانال‌های ثبت‌شده: ${channels.length}\n\n` +
    "از دکمه‌های زیر برای مدیریت کانال‌ها استفاده کنید.",
    requiredChannelsMenu()
  );
}

async function startAddRequiredChannel(pool, token, ownerId) {
  await setState(
    pool,
    ownerId,
    "waiting_required_channel_id",
    {}
  );

  return sendMessage(
    token,
    ownerId,
    "➕ افزودن کانال عضویت اجباری\n\n" +
    "شناسه عددی کانال را ارسال کنید.\n\n" +
    "مثال: -1001234567890\n\n" +
    "ربات باید در کانال دسترسی مدیریتی لازم را داشته باشد.",
    requiredChannelsMenu()
  );
}

async function saveRequiredChannelId(pool, token, ownerId, channelId) {
  const value = String(channelId || "").trim();

  if (!/^-?\d+$/.test(value)) {
    return sendMessage(
      token,
      ownerId,
      "❌ شناسه کانال معتبر نیست.\nشناسه عددی کانال را دوباره ارسال کنید:",
      requiredChannelsMenu()
    );
  }

  await setState(
    pool,
    ownerId,
    "waiting_required_channel_link",
    { channelId: value }
  );

  return sendMessage(
    token,
    ownerId,
    "حالا لینک عضویت کانال را ارسال کنید.\n\n" +
    "مثال:\nhttps://ble.ir/channelname",
    requiredChannelsMenu()
  );
}

async function saveRequiredChannelLink(pool, token, ownerId, state, link) {
  const value = String(link || "").trim();

  if (!/^https?:\/\/\S+$/i.test(value)) {
    return sendMessage(
      token,
      ownerId,
      "❌ لینک معتبر نیست. لطفاً لینک کامل کانال را با https:// ارسال کنید:",
      requiredChannelsMenu()
    );
  }

  const channelId = String(state.data?.channelId || "");

  if (!channelId) {
    await clearState(pool, ownerId);

    return sendMessage(
      token,
      ownerId,
      "اطلاعات کانال پیدا نشد. دوباره اقدام کنید.",
      requiredChannelsMenu()
    );
  }

  try {
    const chat = await baleRequest(
      process.env.BALE_BOT_TOKEN,
      "getChat",
      { chat_id: channelId }
    );

    const title = chat?.title || "";

    await pool.query(
      `INSERT INTO bale_required_channels
        (channel_id, invite_link, title, active)
       VALUES($1, $2, $3, TRUE)
       ON CONFLICT(channel_id)
       DO UPDATE SET
         invite_link = EXCLUDED.invite_link,
         title = EXCLUDED.title,
         active = TRUE`,
      [channelId, value, title]
    );

    await clearState(pool, ownerId);

    return sendMessage(
      process.env.BALE_BOT_TOKEN,
      ownerId,
      `✅ کانال با موفقیت ثبت شد.\n\n` +
      `نام کانال: ${title || "بدون عنوان"}\n` +
      `شناسه: ${channelId}\n\n` +
      "از این پس عضویت در این کانال برای کاربران الزامی است.",
      requiredChannelsMenu()
    );
  } catch (error) {
    console.error("Add required channel error:", error);

    return sendMessage(
      process.env.BALE_BOT_TOKEN,
      ownerId,
      `❌ ثبت کانال ناموفق بود.\n\n${error.message}\n\n` +
      "شناسه کانال را بررسی کنید و مطمئن شوید ربات به کانال دسترسی دارد.",
      requiredChannelsMenu()
    );
  }
}

async function listRequiredChannels(pool, token, ownerId) {
  const channels = await getAllRequiredChannels(pool);

  if (!channels.length) {
    return sendMessage(
      token,
      ownerId,
      "هنوز هیچ کانالی ثبت نشده است.",
      requiredChannelsMenu()
    );
  }

  let message = "📋 فهرست کانال‌های عضویت اجباری\n\n";

  for (const channel of channels) {
    message +=
      `شناسه داخلی: ${channel.id}\n` +
      `نام: ${channel.title || "بدون عنوان"}\n` +
      `شناسه کانال: ${channel.channel_id}\n` +
      `لینک: ${channel.invite_link}\n` +
      `وضعیت: ${channel.active ? "فعال" : "غیرفعال"}\n` +
      "----------------------\n";
  }

  return sendMessage(
    token,
    ownerId,
    message,
    requiredChannelsMenu()
  );
}

async function startRemoveRequiredChannel(pool, token, ownerId) {
  await setState(
    pool,
    ownerId,
    "waiting_remove_required_channel",
    {}
  );

  return sendMessage(
    token,
    ownerId,
    "🗑 حذف کانال عضویت اجباری\n\n" +
    "شناسه داخلی کانال را از فهرست کانال‌ها ارسال کنید.\n\n" +
    "برای لغو، دکمه لغو عملیات را بزنید.",
    requiredChannelsMenu()
  );
}

async function removeRequiredChannel(pool, token, ownerId, text) {
  const id = Number(String(text || "").trim());

  if (!Number.isSafeInteger(id) || id <= 0) {
    return sendMessage(
      token,
      ownerId,
      "❌ شناسه داخلی معتبر نیست. دوباره وارد کنید:",
      requiredChannelsMenu()
    );
  }

  const result = await pool.query(
    `DELETE FROM bale_required_channels
     WHERE id = $1
     RETURNING title, channel_id`,
    [id]
  );

  await clearState(pool, ownerId);

  if (!result.rows.length) {
    return sendMessage(
      token,
      ownerId,
      "❌ کانالی با این شناسه داخلی پیدا نشد.",
      requiredChannelsMenu()
    );
  }

  return sendMessage(
    token,
    ownerId,
    `✅ کانال حذف شد.\n\n` +
    `نام: ${result.rows[0].title || "بدون عنوان"}\n` +
    `شناسه کانال: ${result.rows[0].channel_id}`,
    requiredChannelsMenu()
  );
}

async function toggleRequiredMembership(pool, token, ownerId) {
  const current = await isRequiredMembershipEnabled(pool);
  const next = !current;

  await pool.query(
    `INSERT INTO bale_bot_settings
      (setting_key, setting_value, updated_at)
     VALUES('required_membership_enabled', $1, NOW())
     ON CONFLICT(setting_key)
     DO UPDATE SET
       setting_value = EXCLUDED.setting_value,
       updated_at = NOW()`,
    [next ? "true" : "false"]
  );

  return sendMessage(
    token,
    ownerId,
    `✅ عضویت اجباری ${next ? "روشن" : "خاموش"} شد.`,
    requiredChannelsMenu()
  );
}

// ---------------------------------------------
// گزارش پرداخت و تأیید درخواست
// ---------------------------------------------

async function publishReport(token, config, request, admin) {
  if (!config.reportChannelId) {
    console.log("Report channel is not configured.");
    return;
  }

  const typeText =
    request.request_type === "buy"
      ? "خرید اشتراک"
      : "تمدید اشتراک";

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
    console.error("Report channel error:", error);
  }
}

async function getOrCreateAdminDeliveryPassword(pool, admin) {
  let password = decryptStoredPassword(admin.password_encrypted);
  if (password) return password;

  // برای حساب‌های قدیمی که رمز قابل‌بازیابی امن ندارند، رمز موقت تازه صادر می‌شود.
  password = crypto.randomBytes(5).toString("hex").toUpperCase();
  const passwordHash = await bcrypt.hash(password, 10);
  const encrypted = encryptStoredPassword(password);
  await pool.query(
    `UPDATE admins
     SET password = $1, password_encrypted = $2, password_last_changed = NOW()
     WHERE id = $3`,
    [passwordHash, encrypted, admin.id]
  );
  return password;
}

async function createAdminPasswordSetupLink(pool, adminId, baleUserId, baseUrl) {
  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  await pool.query(
    `UPDATE bale_admin_password_setup_tokens
     SET consumed_at=NOW() WHERE admin_id=$1 AND consumed_at IS NULL`,
    [adminId]
  );
  await pool.query(
    `INSERT INTO bale_admin_password_setup_tokens(token_hash,admin_id,bale_user_id,expires_at)
     VALUES($1,$2,$3,NOW() + INTERVAL '24 hours')`,
    [tokenHash, adminId, String(baleUserId)]
  );
  const root = String(baseUrl || "https://madrase-man.onrender.com").replace(/\/$/, "");
  return `${root}/set-admin-password?token=${encodeURIComponent(rawToken)}`;
}

async function resendApprovedCredentials(pool, token, userId, baseUrl) {
  const found = await pool.query(
    `SELECT a.id, a.username, a.school_name, a.subscription_code,
            a.subscription_expires_at, a.password_encrypted,
            a.password_setup_completed
     FROM bale_payment_requests r
     JOIN admins a ON a.id = r.admin_id
     WHERE r.bale_user_id = $1
       AND r.request_type = 'buy'
       AND r.status = 'approved'
     ORDER BY r.reviewed_at DESC NULLS LAST, r.id DESC
     LIMIT 1`,
    [String(userId)]
  );
  if (!found.rows.length) return false;

  const admin = found.rows[0];
  const expiry = admin.subscription_expires_at
    ? new Date(admin.subscription_expires_at).toLocaleDateString("fa-IR")
    : "ثبت نشده";
  const purchaseState = await getUserPurchaseState(pool, userId);
  let credentialText;
  if (!admin.password_setup_completed) {
    const setupUrl = await createAdminPasswordSetupLink(pool, admin.id, userId, baseUrl);
    credentialText =
      `نام کاربری مدیر: ${admin.username}\n` +
      `لینک تعیین رمز دلخواه (اعتبار ۲۴ ساعت): ${setupUrl}\n`;
  } else {
    const password = await getOrCreateAdminDeliveryPassword(pool, admin);
    credentialText = `نام کاربری مدیر: ${admin.username}\nرمز عبور: ${password}\n`;
  }

  await sendAndPinMessage(
    token,
    userId,
    `🔐 مشخصات ورود مدرسه شما\n\n` +
    `مدرسه: ${admin.school_name}\n` +
    credentialText +
    `کد اشتراک: ${admin.subscription_code || "ثبت نشده"}\n` +
    `اعتبار تا: ${expiry}\n\n` +
    "این پیام دوباره ارسال و سنجاق شد. اطلاعات ورود را در اختیار دیگران قرار ندهید.",
    mainMenu(purchaseState)
  );
  return true;
}

async function approveRequest(pool, token, config, requestId) {
  const client = await pool.connect();

  let request;
  let admin;
  let temporaryPassword = null;
  let passwordSetupUrl = null;

  try {
    await client.query("BEGIN");

    const found = await client.query(
      `SELECT * FROM bale_payment_requests
       WHERE id = $1 FOR UPDATE`,
      [requestId]
    );

    request = found.rows[0];

    if (!request) {
      throw new Error("درخواست پیدا نشد.");
    }

    if (request.status !== "pending_review") {
      throw new Error(
        "این درخواست در انتظار بررسی نیست یا قبلاً بررسی شده است."
      );
    }

    if (request.request_type === "buy") {
      temporaryPassword = crypto.randomBytes(5).toString("hex");

      const passwordHash = await bcrypt.hash(
        temporaryPassword,
        10
      );

      const subscriptionCode =
        "MAD-" +
        crypto.randomBytes(3).toString("hex").toUpperCase();

      const created = await client.query(
        `INSERT INTO admins
          (username, password, password_encrypted, password_setup_completed,
           school_name, subscription_code, subscription_active,
           subscription_expires_at, must_change_password, password_last_changed)
         VALUES($1, $2, NULL, false, $3, $4, true, NOW() + INTERVAL '1 year', false, NOW())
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
               GREATEST(
                 COALESCE(subscription_expires_at, NOW()),
                 NOW()
               ) + INTERVAL '1 year'
         WHERE id = $1
         RETURNING id, username, school_name, subscription_code,
                   subscription_expires_at`,
        [request.admin_id]
      );

      if (!updated.rows.length) {
        throw new Error(
          "مدرسه مربوط به درخواست تمدید پیدا نشد."
        );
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

  if (request.request_type === "buy") {
    passwordSetupUrl = await createAdminPasswordSetupLink(
      pool, admin.id, request.bale_user_id, config.webhookBaseUrl
    );
  }

  const expiry = admin.subscription_expires_at
    ? new Date(admin.subscription_expires_at).toLocaleDateString("fa-IR")
    : "ثبت نشده";

  if (request.request_type === "buy") {
    await sendAndPinMessage(
      token,
      request.bale_user_id,
      `✅ خرید اشتراک تأیید شد.\n\n` +
      `مدرسه: ${admin.school_name}\n` +
      `نام کاربری مدیر: ${admin.username}\n` +
      `لینک تعیین رمز دلخواه (اعتبار ۲۴ ساعت): ${passwordSetupUrl}\n` +
      `کد اشتراک: ${admin.subscription_code}\n` +
      `اعتبار تا: ${expiry}\n\n` +
      "پس از بازکردن لینک، رمز شخصی خود را تعیین کنید. این پیام سنجاق شده است.",
      mainMenu(await getUserPurchaseState(pool, request.bale_user_id))
    );

    await sendMessage(
      token,
      config.ownerId,
      `✅ خرید اشتراک تأیید شد.\n` +
      `مدرسه: ${admin.school_name}\n` +
      `نام کاربری: ${admin.username}\n` +
      `کد اشتراک: ${admin.subscription_code}`,
      ownerMenu()
    );
  } else {
    await sendAndPinMessage(
      token,
      request.bale_user_id,
      `✅ تمدید اشتراک مدرسه ${admin.school_name} انجام شد.\n` +
      `کد اشتراک: ${admin.subscription_code}\n` +
      `اعتبار تا: ${expiry}`,
      mainMenu(await getUserPurchaseState(pool, request.bale_user_id))
    );

    await sendMessage(
      token,
      config.ownerId,
      `✅ تمدید اشتراک انجام شد.\n` +
      `مدرسه: ${admin.school_name}\n` +
      `اعتبار تا: ${expiry}`,
      ownerMenu()
    );
  }

  await publishReport(token, config, request, admin);
}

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
    throw new Error(
      "درخواست پیدا نشد یا قبلاً بررسی شده است."
    );
  }

  const request = result.rows[0];

  await sendMessage(
    token,
    request.bale_user_id,
    "❌ درخواست اشتراک شما تأیید نشد.\nاگر فکر می‌کنید اشتباهی رخ داده، با پشتیبانی تماس بگیرید.",
    mainMenu(await getUserPurchaseState(pool, request.bale_user_id))
  );

  await sendMessage(
    token,
    config.ownerId,
    `درخواست شماره ${requestId} رد شد.`,
    ownerMenu()
  );
}

async function showRequestDetail(pool, token, ownerId, id) {
  const result = await pool.query(
    "SELECT * FROM bale_payment_requests WHERE id = $1",
    [id]
  );

  if (!result.rows.length) {
    return sendMessage(
      token,
      ownerId,
      "درخواست پیدا نشد.",
      ownerMenu()
    );
  }

  const item = result.rows[0];

  return sendMessage(
    token,
    ownerId,
    `جزئیات درخواست ${item.id}\n` +
    `مدرسه: ${item.school_name}\n` +
    `نام کاربری: ${item.username || "—"}\n` +
    `نوع: ${item.request_type}\n` +
    `وضعیت: ${item.status}\n` +
    `مبلغ: ${Number(item.amount_toman).toLocaleString("en-US")} تومان`,
    ownerMenu()
  );
}

// ---------------------------------------------
// حذف مدیر
// ---------------------------------------------

async function startDeleteAdmin(pool, token, ownerId) {
  await setState(pool, ownerId, "waiting_delete_admin_lookup", {});

  return sendMessage(
    token,
    ownerId,
    "🗑 حذف مدیر مدرسه\n\n" +
    "شناسه عددی مدیر یا نام کاربری او را ارسال کنید.\n\n" +
    "برای لغو، دکمه لغو عملیات را بزنید.",
    deleteConfirmMenu()
  );
}

async function findAdminForDeletion(pool, token, ownerId, searchText) {
  const value = String(searchText || "").trim().replace(/^@/, "");

  if (!value) {
    return sendMessage(
      token,
      ownerId,
      "شناسه یا نام کاربری را وارد کنید:",
      deleteConfirmMenu()
    );
  }

  let result;

  if (/^\d+$/.test(value)) {
    result = await pool.query(
      `SELECT id, username, school_name, subscription_active,
              subscription_expires_at, subscription_code
       FROM admins
       WHERE id = $1`,
      [Number(value)]
    );
  } else {
    result = await pool.query(
      `SELECT id, username, school_name, subscription_active,
              subscription_expires_at, subscription_code
       FROM admins
       WHERE username = $1`,
      [value]
    );
  }

  if (!result.rows.length) {
    return sendMessage(
      token,
      ownerId,
      "❌ مدیری با این شناسه یا نام کاربری پیدا نشد.\n\nدوباره شناسه یا نام کاربری را وارد کنید:",
      deleteConfirmMenu()
    );
  }

  const admin = result.rows[0];

  await setState(
    pool,
    ownerId,
    "confirm_delete_admin",
    { adminId: admin.id }
  );

  const expiry = admin.subscription_expires_at
    ? new Date(admin.subscription_expires_at).toLocaleDateString("fa-IR")
    : "ثبت نشده";

  return sendMessage(
    token,
    ownerId,
    `⚠️ تأیید حذف مدیر\n\n` +
    `نام مدرسه: ${admin.school_name}\n` +
    `شناسه مدیر: ${admin.id}\n` +
    `نام کاربری: ${admin.username}\n` +
    `کد اشتراک: ${admin.subscription_code || "ثبت نشده"}\n` +
    `وضعیت اشتراک: ${admin.subscription_active ? "فعال" : "غیرفعال"}\n` +
    `پایان اشتراک: ${expiry}\n\n` +
    `⚠️ با حذف این مدیر، اطلاعات وابسته به او نیز طبق تنظیمات دیتابیس حذف می‌شوند؛ از جمله اطلاعات معلمان، کلاس‌ها و دانش‌آموزان مرتبط.\n\n` +
    `اگر از حذف این مدرسه مطمئن هستید، دکمه تأیید حذف را بزنید.`,
    deleteConfirmMenu()
  );
}

async function confirmDeleteAdmin(pool, token, ownerId, state) {
  const adminId = Number(state.data?.adminId);

  if (!Number.isSafeInteger(adminId) || adminId <= 0) {
    await clearState(pool, ownerId);

    return sendMessage(
      token,
      ownerId,
      "❌ اطلاعات مدیر برای حذف معتبر نیست. دوباره اقدام کنید.",
      ownerMenu()
    );
  }

  const result = await pool.query(
    `DELETE FROM admins
     WHERE id = $1
     RETURNING id, username, school_name`,
    [adminId]
  );

  await clearState(pool, ownerId);

  if (!result.rows.length) {
    return sendMessage(
      token,
      ownerId,
      "❌ مدیر موردنظر پیدا نشد یا قبلاً حذف شده است.",
      ownerMenu()
    );
  }

  const deleted = result.rows[0];

  return sendMessage(
    token,
    ownerId,
    `✅ مدیر با موفقیت حذف شد.\n\n` +
    `نام مدرسه: ${deleted.school_name}\n` +
    `شناسه مدیر: ${deleted.id}\n` +
    `نام کاربری: ${deleted.username}\n\n` +
    "اطلاعات وابسته‌ای که رابطه حذف آبشاری دارند نیز حذف شده‌اند.",
    ownerMenu()
  );
}

// ---------------------------------------------
// دستورات پنل مالک
// ---------------------------------------------

function reportStatusLabel(status) {
  return ({ new: "جدید", in_progress: "در حال بررسی", resolved: "حل‌شده" })[status] || status;
}

async function showUserReports(pool, token, ownerId) {
  const result = await pool.query(
    `SELECT id, bale_user_id, category, description, status, created_at
     FROM bale_user_reports ORDER BY created_at DESC LIMIT 10`
  );
  const lines = result.rows.map(report =>
    `#${report.id} | ${report.category} | ${reportStatusLabel(report.status)}\n` +
    `کاربر بله: ${report.bale_user_id}\n` +
    `${String(report.description).slice(0, 140)}\n` +
    `جزئیات: /report_${report.id} | پاسخ: /reply_${report.id} | بررسی: /review_${report.id} | حل شد: /resolve_${report.id}`
  );
  return sendMessage(token, ownerId,
    `📬 گزارش‌های کاربران (آخرین ${result.rows.length} مورد)\n\n${lines.join("\n\n────────────\n\n") || "هنوز گزارشی ثبت نشده است."}`,
    ownerMenu());
}


function featureSuggestionStatusLabel(status) {
  return ({ pending: "در انتظار بررسی", reviewing: "در حال بررسی", accepted: "پذیرفته‌شده", rejected: "ردشده" })[status] || status;
}
async function showFeatureSuggestions(pool, token, ownerId) {
  const result = await pool.query("SELECT fs.id, fs.school_id, a.school_name, fs.user_role, fs.category, fs.title, fs.description, fs.status FROM feature_suggestions fs JOIN admins a ON a.id=fs.school_id ORDER BY fs.created_at DESC LIMIT 10");
  const lines = result.rows.map(item =>
    "#" + item.id + " | " + featureSuggestionStatusLabel(item.status) + "\n" +
    "مدرسه: " + String(item.school_name || "نامشخص").slice(0,100) + " (شناسه " + item.school_id + ")\n" +
    "ثبت‌کننده: " + (({admin:"مدیر",teacher:"معلم",student:"دانش‌آموز"})[item.user_role] || item.user_role) + " | دسته: " + item.category + "\n" +
    "عنوان: " + String(item.title || "").slice(0,120) + "\n" +
    "شرح: " + String(item.description || "").replace(/\s+/g," ").slice(0,160) + "\n" +
    "جزئیات: /suggestion_" + item.id + " | بررسی: /suggestion_review_" + item.id + " | پذیرش: /suggestion_accept_" + item.id + " | رد: /suggestion_reject_" + item.id + " | پاسخ: /suggestion_reply_" + item.id
  );
  return sendMessage(token, ownerId, "💡 پیشنهادهای قابلیت (آخرین " + result.rows.length + " مورد)\n\n" + (lines.join("\n\n──────────\n\n") || "هنوز پیشنهادی ثبت نشده است.") + "\n\n🌐 سایت مستقل پیشنهادها:\nhttps://salehrdayy-prog.github.io/madrase-man/feature-suggestions/", { inline_keyboard: [[{ text: "🌐 باز کردن سایت پیشنهادات", url: "https://salehrdayy-prog.github.io/madrase-man/feature-suggestions/" }]] });
}
async function showFeatureSuggestionDetail(pool, token, ownerId, id) {
  const result = await pool.query("SELECT fs.id,fs.school_id,a.school_name,fs.user_role,fs.category,fs.title,fs.description,fs.status,fs.admin_note,fs.created_at FROM feature_suggestions fs JOIN admins a ON a.id=fs.school_id WHERE fs.id=$1 LIMIT 1",[id]);
  if (!result.rows.length) return sendMessage(token,ownerId,"پیشنهاد موردنظر پیدا نشد.",ownerMenu());
  const item=result.rows[0];
  return sendMessage(token,ownerId,
    "💡 جزئیات پیشنهاد #"+item.id+"\n\nمدرسه: "+(item.school_name||"نامشخص")+" (شناسه "+item.school_id+")\nثبت‌کننده: "+(( {admin:"مدیر",teacher:"معلم",student:"دانش‌آموز"})[item.user_role]||item.user_role)+"\nدسته: "+item.category+"\nوضعیت: "+featureSuggestionStatusLabel(item.status)+"\n\nعنوان:\n"+String(item.title||"").slice(0,250)+"\n\nشرح:\n"+String(item.description||"").slice(0,2000)+"\n\nپاسخ مالک:\n"+String(item.admin_note||"ثبت نشده").slice(0,800)+"\n\n/suggestion_review_"+item.id+" بررسی\n/suggestion_accept_"+item.id+" پذیرش\n/suggestion_reject_"+item.id+" رد\n/suggestion_reply_"+item.id+" پاسخ",ownerMenu());
}
async function setFeatureSuggestionStatus(pool,token,ownerId,id,status) {
  if (!["reviewing","accepted","rejected"].includes(status)) return sendMessage(token,ownerId,"وضعیت نامعتبر است.",ownerMenu());
  const result=await pool.query("UPDATE feature_suggestions SET status=$2,updated_at=NOW() WHERE id=$1 RETURNING id",[id,status]);
  if(!result.rows.length) return sendMessage(token,ownerId,"پیشنهاد پیدا نشد.",ownerMenu());
  return sendMessage(token,ownerId,"وضعیت پیشنهاد #"+id+" به «"+featureSuggestionStatusLabel(status)+"» تغییر کرد.",ownerMenu());
}
async function startFeatureSuggestionReply(pool,token,ownerId,id) {
  const result=await pool.query("SELECT id FROM feature_suggestions WHERE id=$1",[id]);
  if(!result.rows.length) return sendMessage(token,ownerId,"پیشنهاد پیدا نشد.",ownerMenu());
  await setState(pool,ownerId,"owner_feature_suggestion_reply",{suggestionId:id});
  return sendMessage(token,ownerId,"پاسخ مالک به پیشنهاد #"+id+" را بنویسید (حداکثر ۱۰۰۰ نویسه). برای لغو /cancel را بفرستید.",ownerMenu());
}

async function showUserReportDetail(pool, token, ownerId, reportId) {
  const result = await pool.query("SELECT * FROM bale_user_reports WHERE id=$1", [reportId]);
  if (!result.rows.length) return sendMessage(token, ownerId, "گزارش موردنظر پیدا نشد.", ownerMenu());
  const report = result.rows[0];
  return sendMessage(token, ownerId,
    `📨 جزئیات گزارش #${report.id}\n\n` +
    `کاربر بله: ${report.bale_user_id}\nنوع: ${report.category}\nوضعیت: ${reportStatusLabel(report.status)}\n` +
    `تاریخ: ${formatDateTime(report.created_at)}\n\nشرح:\n${String(report.description).slice(0, 1500)}\n\n` +
    `راه‌حل پیشنهادی:\n${String(report.proposed_solution || "ثبت نشده").slice(0, 900)}\n\n` +
    `پاسخ مالک:\n${String(report.owner_reply || "هنوز پاسخی ثبت نشده").slice(0, 900)}\n\n` +
    `برای پاسخ: /reply_${report.id}\nبرای درحال بررسی: /review_${report.id}\nبرای حل‌شده: /resolve_${report.id}`,
    ownerMenu());
}

async function setUserReportStatus(pool, token, ownerId, reportId, status) {
  const result = await pool.query(
    `UPDATE bale_user_reports SET status=$2, updated_at=NOW(),
       resolved_at=CASE WHEN $2='resolved' THEN NOW() ELSE NULL END
     WHERE id=$1 RETURNING bale_user_id`,
    [reportId, status]
  );
  if (!result.rows.length) return sendMessage(token, ownerId, "گزارش موردنظر پیدا نشد.", ownerMenu());
  const statusText = reportStatusLabel(status);
  await sendMessage(token, result.rows[0].bale_user_id,
    `📨 وضعیت گزارش شماره ${reportId} به «${statusText}» تغییر کرد.`);
  return sendMessage(token, ownerId, `✅ وضعیت گزارش #${reportId} به ${statusText} تغییر کرد.`, ownerMenu());
}

async function handleOwnerCommand(pool, token, config, text, userId) {
  if (
    text === "/owner" ||
    text === "/start" ||
    text === BUTTONS.OWNER_PANEL
  ) {
    await clearState(pool, userId);

    return sendMessage(
      token,
      userId,
      "👑 پنل مدیریت ربات مدیریت مدرسه",
      ownerMenu()
    );
  }

  if (text === BUTTONS.WEBHOOK_FAILED || text === "/webhook_failed") {
    const failed = await pool.query(
      "SELECT update_id, attempts, last_error, received_at FROM bale_webhook_updates WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 10"
    );
    if (!failed.rows.length) {
      return sendMessage(token, userId, "✅ هیچ وب‌هوک ناموفقی در صف وجود ندارد.", ownerMenu());
    }
    const lines = failed.rows.map(item => {
      const errorText = String(item.last_error || "بدون شرح خطا").split("\n")[0].slice(0, 180);
      return "شناسه: " + item.update_id +
        "\nتلاش‌ها: " + item.attempts +
        "\nخطا: " + errorText +
        "\nبرای تلاش مجدد: /webhook_retry_" + item.update_id;
    });
    return sendMessage(
      token,
      userId,
      "🧰 وب‌هوک‌های ناموفق (حداکثر ۱۰ مورد اخیر)\n\n" + lines.join("\n\n──────────\n\n"),
      ownerMenu()
    );
  }

  const webhookRetryMatch = text.match(/^\/webhook_retry_(\d+)$/);
  if (webhookRetryMatch) {
    const updateId = webhookRetryMatch[1];
    const retried = await pool.query(
      "UPDATE bale_webhook_updates SET status='pending', attempts=0, next_attempt_at=NOW(), locked_at=NULL, processed_at=NULL, last_error=NULL, updated_at=NOW() WHERE update_id=$1 AND status='failed' RETURNING update_id",
      [updateId]
    );
    if (!retried.rows.length) {
      return sendMessage(token, userId, "وب‌هوک ناموفق با این شناسه پیدا نشد یا قبلاً دوباره در صف قرار گرفته است.", ownerMenu());
    }
    return sendMessage(
      token,
      userId,
      "✅ وب‌هوک " + updateId + " دوباره در صف قرار گرفت. پردازش خودکار طی چند ثانیه انجام می‌شود.",
      ownerMenu()
    );
  }

  if (text === BUTTONS.SCHOOLS || text === "/schools") {
    return showSchools(pool, token, userId);
  }

  if (text === BUTTONS.USERS || text === "/users") {
    return showUsers(pool, token, userId);
  }

  if (text === BUTTONS.PAYMENTS || text === "/payments") {
    return listRequests(
      pool,
      token,
      config,
      "pending_review",
      "درخواست‌های خرید",
      "buy"
    );
  }

  if (text === BUTTONS.RENEWALS || text === "/renewals") {
    return listRequests(
      pool,
      token,
      config,
      "pending_review",
      "درخواست‌های تمدید",
      "renew"
    );
  }

  if (text === BUTTONS.DELETE_ADMIN || text === "/deleteadmin") {
    return startDeleteAdmin(pool, token, userId);
  }

  if (text === BUTTONS.OWNER_REPORTS || text === "/reports") {
    return showUserReports(pool, token, userId);
  }

  if (text === BUTTONS.FEATURE_SUGGESTIONS || text === "/suggestions") return showFeatureSuggestions(pool, token, userId);
  const sd = text.match(/^\/suggestion_(\d+)$/); if (sd) return showFeatureSuggestionDetail(pool, token, userId, Number(sd[1]));
  const sr = text.match(/^\/suggestion_reply_(\d+)$/); if (sr) return startFeatureSuggestionReply(pool, token, userId, Number(sr[1]));
  const sv = text.match(/^\/suggestion_review_(\d+)$/); if (sv) return setFeatureSuggestionStatus(pool, token, userId, Number(sv[1]), "reviewing");
  const sa = text.match(/^\/suggestion_accept_(\d+)$/); if (sa) return setFeatureSuggestionStatus(pool, token, userId, Number(sa[1]), "accepted");
  const sj = text.match(/^\/suggestion_reject_(\d+)$/); if (sj) return setFeatureSuggestionStatus(pool, token, userId, Number(sj[1]), "rejected");

  const reportDetailMatch = text.match(/^\/report_(\d+)$/);
  if (reportDetailMatch) return showUserReportDetail(pool, token, userId, Number(reportDetailMatch[1]));

  const reportReplyMatch = text.match(/^\/reply_(\d+)$/);
  if (reportReplyMatch) {
    const reportId = Number(reportReplyMatch[1]);
    const exists = await pool.query("SELECT id FROM bale_user_reports WHERE id=$1", [reportId]);
    if (!exists.rows.length) return sendMessage(token, userId, "گزارش موردنظر پیدا نشد.", ownerMenu());
    await setState(pool, userId, "owner_report_reply", { reportId });
    return sendMessage(token, userId, `پاسخ خود به گزارش #${reportId} را ارسال کنید:`, ownerMenu());
  }

  const reportReviewMatch = text.match(/^\/review_(\d+)$/);
  if (reportReviewMatch) return setUserReportStatus(pool, token, userId, Number(reportReviewMatch[1]), "in_progress");

  const reportResolveMatch = text.match(/^\/resolve_(\d+)$/);
  if (reportResolveMatch) return setUserReportStatus(pool, token, userId, Number(reportResolveMatch[1]), "resolved");

  if (text === BUTTONS.REQUIRED_CHANNELS) {
    await clearState(pool, userId);
    return showRequiredChannelsPanel(pool, token, userId);
  }

  if (text === BUTTONS.ADD_REQUIRED_CHANNEL) {
    return startAddRequiredChannel(pool, token, userId);
  }

  if (text === BUTTONS.LIST_REQUIRED_CHANNELS) {
    return listRequiredChannels(pool, token, userId);
  }

  if (text === BUTTONS.REMOVE_REQUIRED_CHANNEL) {
    return startRemoveRequiredChannel(pool, token, userId);
  }

  if (text === BUTTONS.TOGGLE_REQUIRED_CHANNELS) {
    return toggleRequiredMembership(pool, token, userId);
  }

  if (text === BUTTONS.SETTINGS || text === "/settings") {
    return showSettings(pool, token, config);
  }

  if (text === BUTTONS.BROADCAST || text === "/broadcast") {
    await setState(pool, userId, "waiting_broadcast", {});

    return sendMessage(
      token,
      userId,
      "پیام یا فایلی را برای ارسال همگانی بفرستید.\nبرای لغو /cancel را بفرستید.",
      ownerMenu()
    );
  }

  if (text === BUTTONS.MANAGER_PANEL) {
    await setState(pool, userId, "owner_manager_panel", {});

    return sendMessage(
      token,
      userId,
      "🧪 وارد پنل آزمایشی مدیر شدید.\n\n" +
      "در این قسمت می‌توانید روند خرید اشتراک و ارسال فاکتور را آزمایش کنید.\n" +
      "هیچ اشتراک واقعی ایجاد یا تمدید نمی‌شود.",
      managerTestMenu()
    );
  }

  const approveMatch = text.match(/^\/approve_(\d+)$/);

  if (approveMatch) {
    try {
      await approveRequest(
        pool,
        token,
        config,
        Number(approveMatch[1])
      );
    } catch (error) {
      console.error("Approve error:", error);

      await sendMessage(
        token,
        userId,
        `⚠️ تأیید انجام نشد:\n${error.message}`,
        ownerMenu()
      );
    }

    return;
  }

  const rejectMatch = text.match(/^\/reject_(\d+)$/);

  if (rejectMatch) {
    try {
      await rejectRequest(
        pool,
        token,
        config,
        Number(rejectMatch[1])
      );
    } catch (error) {
      await sendMessage(
        token,
        userId,
        `⚠️ رد انجام نشد:\n${error.message}`,
        ownerMenu()
      );
    }

    return;
  }

  const detailMatch = text.match(/^\/detail_(\d+)$/);

  if (detailMatch) {
    return showRequestDetail(
      pool,
      token,
      userId,
      Number(detailMatch[1])
    );
  }

  if (text === "/testinvoice") {
    return sendTestInvoice(pool, token, userId);
  }
}

// ---------------------------------------------
// منوی کاربران
// ---------------------------------------------

async function handleUserMenu(pool, token, config, userId, text) {
  const purchaseState = await getUserPurchaseState(pool, userId);
  const menu = mainMenu(purchaseState);

  if (text === BUTTONS.FEEDBACK) {
    await setState(pool, userId, "feedback_category", {});
    return sendMessage(token, userId, "نوع گزارش یا پیشنهاد را انتخاب کنید:", feedbackCategoryMenu());
  }

  if (text === BUTTONS.MORE_FEATURES) {
    if (config.moreFeaturesUrl) {
      return sendMessage(token, userId, "برای ورود به سایت امکانات بیشتر روی پیوند زیر بزنید:", {
        inline_keyboard: [[{ text: "🚀 ورود به امکانات بیشتر", url: config.moreFeaturesUrl }]]
      });
    }
    return sendMessage(token, userId, "🌐 سایت امکانات بیشتر هنوز راه‌اندازی نشده است. پس از آماده‌شدن سایت، همین دکمه شما را به آن منتقل می‌کند.");
  }

  if (text === BUTTONS.HELP || text === "/help") {
    const purchaseNote = purchaseState.purchasePending
      ? "\n\n⏳ درخواست خرید شما در حال بررسی است؛ درخواست جدید ثبت نکنید."
      : purchaseState.hasPurchased
        ? "\n\nبرای این حساب خرید جدید غیرفعال است و فقط امکان تمدید اشتراک وجود دارد."
        : "";
    return sendMessage(
      token,
      userId,
      "راهنمای خرید:\n\n" +
      "۱. خرید اشتراک را انتخاب کنید.\n" +
      "۲. نام مدرسه و نام کاربری را وارد کنید.\n" +
      "۳. فاکتور برای شما ارسال می‌شود.\n" +
      "۴. پس از پرداخت، رسید را ارسال کنید.\n" +
      "۵. پس از تأیید مالک، اشتراک فعال می‌شود.\n\n" +
      "مبلغ اشتراک سالانه: ۱۵۰ هزار تومان" + purchaseNote,
      menu
    );
  }

  if (text === BUTTONS.BUY || text === "/buy") {
    if (purchaseState.hasPurchased) {
      return sendMessage(token, userId,
        "✅ این حساب قبلاً اشتراک خریداری کرده است. امکان خرید اشتراک جدید وجود ندارد؛ برای ادامه فقط از گزینه «تمدید اشتراک» استفاده کنید.",
        menu);
    }
    if (purchaseState.purchasePending) {
      return sendMessage(token, userId,
        "⏳ درخواست خرید قبلی شما هنوز در حال بررسی است. پس از تعیین تکلیف آن می‌توانید اقدام کنید.",
        menu);
    }
    await setState(pool, userId, "buy_school_name", {});

    return sendMessage(
      token,
      userId,
      "🏫 نام مدرسه را وارد کنید:",
      menu
    );
  }

  if (text === BUTTONS.RENEW || text === "/renew") {
    await setState(pool, userId, "renew_code", {});

    return sendMessage(
      token,
      userId,
      "🔑 کد اشتراک مدرسه را وارد کنید:",
      mainMenu(await getUserPurchaseState(pool, userId))
    );
  }
}

// ---------------------------------------------
// رسید پرداخت
// ---------------------------------------------

async function handleReceipt(pool, token, config, message, state) {
  const userId = String(message.from.id);
  const requestId = Number(state.data?.requestId);
  const receiptChatId = String(message.chat.id);
  const receiptMessageId = normalizeMessageId(message.message_id);

  const hasPhoto =
    Array.isArray(message.photo) &&
    message.photo.length > 0;

  const hasDocument = Boolean(message.document);
  const hasText = Boolean(message.text);

  if (!hasPhoto && !hasDocument && !hasText) {
    return sendMessage(
      token,
      userId,
      "لطفاً تصویر رسید، فایل رسید یا توضیحات پرداخت را ارسال کنید.",
      mainMenu(await getUserPurchaseState(pool, userId))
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
      receiptChatId,
      receiptMessageId,
      type,
      userId
    ]
  );

  if (!result.rows.length) {
    // اگر Update قبلی پس از ثبت رسید و پیش از اعلان مالک متوقف شده باشد،
    // همان پیام رسید را می‌توان دوباره پردازش کرد؛ رسید دیگری جایگزین نمی‌شود.
    const existing = await pool.query(
      `SELECT status, receipt_chat_id, receipt_message_id
         FROM bale_payment_requests
        WHERE id = $1 AND bale_user_id = $2`,
      [requestId, userId]
    );

    const savedReceipt = existing.rows[0];
    const isSameReceipt =
      savedReceipt &&
      savedReceipt.status === "pending_review" &&
      String(savedReceipt.receipt_chat_id) === receiptChatId &&
      String(savedReceipt.receipt_message_id) === String(receiptMessageId);

    if (isSameReceipt) {
      await notifyOwnerAboutReceipt(pool, token, requestId, config);

      // پس از موفقیت اعلان مالک، state را پیش از پیام تأیید کاربر پاک می‌کنیم
      // تا شکست پیام تأیید باعث ارسال دوباره اعلان مالک در retry نشود.
      await clearState(pool, userId);

      await sendMessage(
        token,
        userId,
        "📨 رسید شما قبلاً ثبت شده است. اعلان آن برای مالک دوباره بررسی و ارسال شد.",
        mainMenu(await getUserPurchaseState(pool, userId))
      );
      return;
    }

    await clearState(pool, userId);

    return sendMessage(
      token,
      userId,
      "درخواست پرداخت فعالی برای ثبت رسید پیدا نشد.",
      mainMenu(await getUserPurchaseState(pool, userId))
    );
  }

  // state فقط پس از موفقیت اعلان مالک پاک می‌شود؛ اما پیش از پیام تأیید
  // کاربر تا شکست پیام تأیید باعث تکرار اعلان مالک در webhook retry نشود.
  await notifyOwnerAboutReceipt(
    pool,
    token,
    requestId,
    config
  );

  await clearState(pool, userId);

  await sendMessage(
    token,
    userId,
    "📨 رسید شما دریافت شد. پس از بررسی مالک، نتیجه اطلاع داده می‌شود.",
    mainMenu(await getUserPurchaseState(pool, userId))
  );
}



// ---------------------------------------------
// پیام همگانی
// ---------------------------------------------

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
      console.error("Broadcast error:", error);
    }
  }

  await clearState(pool, ownerId);

  await sendMessage(
    token,
    ownerId,
    `📢 ارسال همگانی تمام شد.\n\nموفق: ${sent}\nناموفق: ${failed}`,
    ownerMenu()
  );
}

// ---------------------------------------------
// مدیریت ورودی‌های متنی و وضعیت‌ها
// ---------------------------------------------

function feedbackCategoryMenu() {
  return {
    keyboard: [
      [{ text: BUTTONS.FEEDBACK_BUG }, { text: BUTTONS.FEEDBACK_PROBLEM }],
      [{ text: BUTTONS.FEEDBACK_SUGGESTION }, { text: BUTTONS.FEEDBACK_OTHER }],
      [{ text: BUTTONS.CANCEL }]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

async function handleTextState(pool, token, config, message, state) {
  const userId = String(message.from.id);
  const text = String(message.text || "").trim();

  if (state.state === "buy_school_name" || state.state === "buy_username") {
    const purchaseState = await getUserPurchaseState(pool, userId);
    if (purchaseState.hasPurchased || purchaseState.purchasePending) {
      await clearState(pool, userId);
      const messageText = purchaseState.hasPurchased
        ? "این حساب قبلاً اشتراک خریده است؛ خرید مجدد امکان‌پذیر نیست و فقط تمدید اشتراک در دسترس است."
        : "درخواست خرید قبلی شما هنوز در حال بررسی است؛ لطفاً تا مشخص‌شدن نتیجه منتظر بمانید.";
      return sendMessage(token, userId, messageText, mainMenu(purchaseState));
    }
  }

  if (state.state === "owner_feature_suggestion_reply") {
    if (userId !== String(config.ownerId)) return clearState(pool,userId);
    const suggestionId=Number(state.data?.suggestionId);
    if(!text || text.length>1000) return sendMessage(token,userId,"پاسخ باید بین ۱ تا ۱۰۰۰ نویسه باشد. دوباره بفرستید:",ownerMenu());
    const updated=await pool.query("UPDATE feature_suggestions SET admin_note=$1,status=CASE WHEN status=$3 THEN $4 ELSE status END,updated_at=NOW() WHERE id=$2 RETURNING id",[text,suggestionId,"pending","reviewing"]);
    await clearState(pool,userId);
    if(!updated.rows.length) return sendMessage(token,userId,"پیشنهاد پیدا نشد.",ownerMenu());
    return sendMessage(token,userId,"پاسخ مالک برای پیشنهاد #"+suggestionId+" ذخیره شد و در پنل سامانه دیده می‌شود.",ownerMenu());
  }

  if (state.state === "owner_report_reply") {
    if (userId !== String(config.ownerId)) return clearState(pool, userId);
    const reportId = Number(state.data?.reportId);
    if (!text || text.length > 3000) return sendMessage(token, userId, "پاسخ باید بین ۱ تا ۳۰۰۰ کاراکتر باشد. دوباره ارسال کنید:", ownerMenu());
    const updated = await pool.query(
      `UPDATE bale_user_reports SET owner_reply=$1, status='in_progress', updated_at=NOW()
       WHERE id=$2 RETURNING bale_user_id`, [text, reportId]
    );
    await clearState(pool, userId);
    if (!updated.rows.length) return sendMessage(token, userId, "گزارش موردنظر پیدا نشد.", ownerMenu());
    await sendMessage(token, updated.rows[0].bale_user_id, `✉️ پاسخ مالک به گزارش شماره ${reportId}:\n\n${text}`);
    return sendMessage(token, userId, `✅ پاسخ گزارش #${reportId} برای کاربر ارسال شد.`, ownerMenu());
  }

  if (state.state === "feedback_category") {
    const categories = new Map([
      [BUTTONS.FEEDBACK_BUG, "خطا"], [BUTTONS.FEEDBACK_PROBLEM, "مشکل"],
      [BUTTONS.FEEDBACK_SUGGESTION, "پیشنهاد"], [BUTTONS.FEEDBACK_OTHER, "سایر"]
    ]);
    const category = categories.get(text);
    if (!category) return sendMessage(token, userId, "لطفاً یکی از دسته‌بندی‌های نمایش‌داده‌شده را انتخاب کنید.", feedbackCategoryMenu());
    await setState(pool, userId, "feedback_description", { category });
    return sendMessage(token, userId, "شرح گزارش را کامل بنویسید. لطفاً اطلاعات ورود یا رمز عبور خود را ارسال نکنید:", { keyboard: [[{ text: BUTTONS.CANCEL }]], resize_keyboard: true });
  }

  if (state.state === "feedback_description") {
    if (text.length < 5 || text.length > 3000) return sendMessage(token, userId, "شرح باید بین ۵ تا ۳۰۰۰ کاراکتر باشد. دوباره ارسال کنید:");
    await setState(pool, userId, "feedback_solution", { ...state.data, description: text });
    return sendMessage(token, userId, "اگر راه‌حل یا پیشنهاد مشخصی دارید بنویسید؛ اگر ندارید فقط یک خط تیره (-) بفرستید:", { keyboard: [[{ text: BUTTONS.CANCEL }]], resize_keyboard: true });
  }

  if (state.state === "feedback_solution") {
    if (text.length > 2000) return sendMessage(token, userId, "راه‌حل پیشنهادی حداکثر ۲۰۰۰ کاراکتر باشد.");
    const solution = text === "-" ? "" : text;
    const created = await pool.query(
      `INSERT INTO bale_user_reports(bale_user_id,category,description,proposed_solution)
       VALUES($1,$2,$3,$4) RETURNING id`,
      [userId, state.data.category, state.data.description, solution]
    );
    await clearState(pool, userId);
    await sendMessage(token, config.ownerId,
      `📨 گزارش تازه #${created.rows[0].id}\nنوع: ${state.data.category}\nکاربر بله: ${userId}\n\n${String(state.data.description).slice(0, 1000)}\n\nراه‌حل پیشنهادی: ${String(solution || "ثبت نشده").slice(0, 500)}\n\nجزئیات: /report_${created.rows[0].id}`,
      ownerMenu());
    return sendMessage(token, userId,
      `✅ گزارش شما با شماره پیگیری #${created.rows[0].id} ثبت شد.\nاز طریق همین ربات وضعیت و پاسخ پشتیبانی به شما اطلاع داده می‌شود.`,
      mainMenu(await getUserPurchaseState(pool, userId)));
  }

  if (state.state === "waiting_receipt") {
    return handleReceipt(pool, token, config, message, state);
  }

  if (state.state === "waiting_broadcast") {
    if (userId !== String(config.ownerId)) {
      return clearState(pool, userId);
    }

    return handleBroadcast(pool, token, config, message);
  }

  if (state.state === "waiting_required_channel_id") {
    if (userId !== String(config.ownerId)) {
      return clearState(pool, userId);
    }

    return saveRequiredChannelId(pool, token, userId, text);
  }

  if (state.state === "waiting_required_channel_link") {
    if (userId !== String(config.ownerId)) {
      return clearState(pool, userId);
    }

    return saveRequiredChannelLink(
      pool,
      token,
      userId,
      state,
      text
    );
  }

  if (state.state === "waiting_remove_required_channel") {
    if (userId !== String(config.ownerId)) {
      return clearState(pool, userId);
    }

    return removeRequiredChannel(pool, token, userId, text);
  }

  if (state.state === "waiting_delete_admin_lookup") {
    if (userId !== String(config.ownerId)) {
      return clearState(pool, userId);
    }

    return findAdminForDeletion(
      pool,
      token,
      userId,
      text
    );
  }

  if (state.state === "confirm_delete_admin") {
    if (userId !== String(config.ownerId)) {
      return clearState(pool, userId);
    }

    if (text === BUTTONS.CONFIRM_DELETE) {
      return confirmDeleteAdmin(
        pool,
        token,
        userId,
        state
      );
    }

    return sendMessage(
      token,
      userId,
      "برای حذف مدیر، دکمه تأیید حذف را بزنید یا عملیات را لغو کنید.",
      deleteConfirmMenu()
    );
  }

  if (state.state === "owner_test_school_name") {
    if (text.length < 2 || text.length > 255) {
      return sendMessage(
        token,
        userId,
        "نام مدرسه معتبر نیست. دوباره وارد کنید:",
        managerTestMenu()
      );
    }

    await setState(
      pool,
      userId,
      "owner_test_username",
      { schoolName: text }
    );

    return sendMessage(
      token,
      userId,
      "👤 نام کاربری آزمایشی مدیر را وارد کنید:",
      managerTestMenu()
    );
  }

  if (state.state === "owner_test_username") {
    const username = text.replace(/^@/, "");

    if (!/^[\p{L}\p{N}_.-]{3,50}$/u.test(username)) {
      return sendMessage(
        token,
        userId,
        "نام کاربری معتبر نیست. دوباره وارد کنید:",
        managerTestMenu()
      );
    }

    await clearState(pool, userId);

    return sendTestInvoice(pool, token, userId);
  }

  if (state.state === "buy_school_name") {
    if (text.length < 2 || text.length > 255) {
      return sendMessage(
        token,
        userId,
        "نام مدرسه معتبر نیست. دوباره وارد کنید:",
        mainMenu(await getUserPurchaseState(pool, userId))
      );
    }

    await setState(
      pool,
      userId,
      "buy_username",
      { schoolName: text }
    );

    return sendMessage(
      token,
      userId,
      "👤 نام کاربری مدیر مدرسه را وارد کنید:",
      mainMenu(await getUserPurchaseState(pool, userId))
    );
  }

  if (state.state === "buy_username") {
    const username = text.replace(/^@/, "");

    if (!/^[\p{L}\p{N}_.-]{3,50}$/u.test(username)) {
      return sendMessage(
        token,
        userId,
        "نام کاربری باید ۳ تا ۵۰ کاراکتر و شامل حروف یا اعداد باشد.",
        mainMenu(await getUserPurchaseState(pool, userId))
      );
    }

    const existing = await pool.query(
      "SELECT id FROM admins WHERE username = $1",
      [username]
    );

    if (existing.rows.length) {
      return sendMessage(
        token,
        userId,
        "این نام کاربری قبلاً استفاده شده است. نام دیگری وارد کنید:",
        mainMenu(await getUserPurchaseState(pool, userId))
      );
    }

    const pending = await pool.query(
      `SELECT id FROM bale_payment_requests
       WHERE username = $1
         AND request_type = 'buy'
         AND status IN ('awaiting_receipt', 'pending_review')`,
      [username]
    );

    if (pending.rows.length) {
      return sendMessage(
        token,
        userId,
        "برای این نام کاربری درخواست در حال بررسی وجود دارد.",
        mainMenu(await getUserPurchaseState(pool, userId))
      );
    }

    await clearState(pool, userId);

    return createPaymentRequest(
      pool,
      token,
      userId,
      {
        schoolName: state.data.schoolName,
        username,
        requestType: "buy"
      }
    );
  }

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
        "❌ کد اشتراک پیدا نشد. دوباره بررسی کنید:",
        mainMenu(await getUserPurchaseState(pool, userId))
      );
    }

    const admin = found.rows[0];

    const pending = await pool.query(
      `SELECT id FROM bale_payment_requests
       WHERE admin_id = $1
         AND request_type = 'renew'
         AND status IN ('awaiting_receipt', 'pending_review')`,
      [admin.id]
    );

    if (pending.rows.length) {
      return sendMessage(
        token,
        userId,
        "برای این مدرسه درخواست تمدید در حال بررسی وجود دارد.",
        mainMenu(await getUserPurchaseState(pool, userId))
      );
    }

    await clearState(pool, userId);

    return createPaymentRequest(
      pool,
      token,
      userId,
      {
        adminId: admin.id,
        schoolName: admin.school_name,
        username: admin.username,
        requestType: "renew"
      }
    );
  }
}

// ---------------------------------------------
// ذخیره فاکتور مالک
// ---------------------------------------------

async function captureOwnerInvoice(pool, config, update, message) {
  if (String(message.from?.id) !== String(config.ownerId)) {
    return false;
  }

  if (!message.invoice) {
    return false;
  }

  await pool.query(
    `INSERT INTO bale_payment_templates
      (update_id, chat_id, message_id, sender_id,
       message_type, message_data, status)
     VALUES($1, $2, $3, $4, 'invoice', $5::jsonb, 'captured')
     ON CONFLICT(update_id)
     DO UPDATE SET
       chat_id = EXCLUDED.chat_id,
       message_id = EXCLUDED.message_id,
       message_data = EXCLUDED.message_data,
       status = 'captured'`,
    [
      update.update_id,
      String(message.chat.id),
      normalizeMessageId(message.message_id),
      String(message.from.id),
      JSON.stringify(message.invoice)
    ]
  );

  await sendMessage(
    config.token,
    message.chat.id,
    "✅ فاکتور پرداخت ذخیره شد و از این پس برای خرید و تمدید استفاده می‌شود."
  );

  console.log("Bale invoice template captured:", {
    updateId: update.update_id,
    chatId: String(message.chat.id),
    messageId: message.message_id
  });

  return true;
}

// ---------------------------------------------
// اتصال امن حساب سایت به حساب بله با کد یک‌بارمصرف
// ---------------------------------------------

function normalizeDigits(value) {
  return String(value || "")
    .replace(/[۰-۹]/g, digit => "۰۱۲۳۴۵۶۷۸۹".indexOf(digit))
    .replace(/[٠-٩]/g, digit => "٠١٢٣٤٥٦٧٨٩".indexOf(digit));
}

async function handleAccountLinkCode(pool, token, message, rawText, expectedRole = null) {
  const code = normalizeDigits(rawText).trim();
  if (!/^\d{6}$/.test(code)) return false;

  // کد اتصال یک‌بارمصرف است و نباید در گروه یا گفت‌وگوی عمومی ارسال شود.
  // در غیر این صورت اعضای گروه می‌توانند کد را ببینند و به‌جای صاحب حساب استفاده کنند.
  if (message?.chat?.type !== "private") {
    await sendMessage(
      token,
      message?.chat?.id,
      "🔒 برای امنیت حساب، کد اتصال را فقط در گفت‌وگوی خصوصی خود با ربات بله ارسال کنید."
    );
    return true;
  }

  const codeHash = crypto.createHash("sha256").update(code).digest("hex");
  const client = await pool.connect();
  let linkedAccount = null;

  try {
    await client.query("BEGIN");

    const codeResult = await client.query(
      `SELECT code_hash, school_id, user_id, role, expires_at, consumed_at
         FROM bale_account_link_codes
        WHERE code_hash = $1
        FOR UPDATE`,
      [codeHash]
    );

    if (!codeResult.rows.length) {
      await client.query("ROLLBACK");
      return false;
    }

    const linkCode = codeResult.rows[0];

    if (expectedRole && linkCode.role !== expectedRole) {
      await client.query("ROLLBACK");
      await sendMessage(token, message.chat.id, `❌ این رمز برای حساب ${linkCode.role === "admin" ? "مدیر" : "معلم"} صادر شده است. لطفاً از گزینه درست اتصال استفاده کنید یا رمز متناسب با نقش خود تولید کنید.`);
      return true;
    }

    if (linkCode.consumed_at || new Date(linkCode.expires_at) <= new Date()) {
      await client.query("ROLLBACK");
      await sendMessage(token, message.chat.id, "⏰ این کد اتصال منقضی شده یا قبلاً استفاده شده است. از داخل سایت کد تازه بگیرید.");
      return true;
    }

    let accountCheck;
    if (linkCode.role === "admin") {
      accountCheck = await client.query(
        "SELECT id FROM admins WHERE id = $1 AND id = $2",
        [linkCode.user_id, linkCode.school_id]
      );
    } else {
      accountCheck = await client.query(
        "SELECT id FROM teachers WHERE id = $1 AND admin_id = $2 AND COALESCE(is_active, TRUE)=TRUE",
        [linkCode.user_id, linkCode.school_id]
      );
    }

    if (!accountCheck.rows.length) {
      await client.query("UPDATE bale_account_link_codes SET consumed_at = NOW() WHERE code_hash = $1", [codeHash]);
      await client.query("COMMIT");
      await sendMessage(token, message.chat.id, "❌ حساب مدرسه پیدا نشد. دوباره از سایت کد اتصال دریافت کنید.");
      return true;
    }

    const baleUserId = String(message.from.id);
    const baleChatId = String(message.chat.id);

    await client.query(
      `UPDATE bale_account_link_codes
          SET consumed_at = NOW()
        WHERE code_hash = $1 AND consumed_at IS NULL`,
      [codeHash]
    );

    await client.query(
      `INSERT INTO bale_account_links
        (school_id, user_id, role, bale_user_id, bale_chat_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (school_id, user_id, role)
       DO UPDATE SET
         bale_user_id = EXCLUDED.bale_user_id,
         bale_chat_id = EXCLUDED.bale_chat_id,
         updated_at = NOW()`,
      [linkCode.school_id, linkCode.user_id, linkCode.role, baleUserId, baleChatId]
    );

    await client.query(
      `INSERT INTO bale_user_preferences (school_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (school_id, user_id, role)
       DO UPDATE SET role = EXCLUDED.role`,
      [linkCode.school_id, linkCode.user_id, linkCode.role]
    );

    await client.query("COMMIT");
    linkedAccount = { role: linkCode.role };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error?.code === "23505") {
      await sendMessage(token, message.chat.id, "⚠️ این حساب بله قبلاً به یک حساب مدرسه متصل شده است. ابتدا اتصال قبلی را بررسی کنید.");
      return true;
    }
    console.error("Bale account linking error:", error);
    await sendMessage(token, message.chat.id, "❌ هنگام اتصال حساب خطایی رخ داد. لطفاً دوباره از سایت کد تازه بگیرید.");
    return true;
  } finally {
    client.release();
  }

  if (linkedAccount) {
    await clearState(pool, message.from.id);
    const actors = await getBaleLinkedActors(pool, message.from.id);
    const current = actors.find(actor => actor.role === linkedAccount.role);
    if (current) await setActiveBaleActor(pool, message.from.id, current);
    if (actors.length > 1) {
      await sendMessage(
        token, message.chat.id,
        `✅ حساب ${linkedAccount.role === "admin" ? "مدیر" : "معلم"} با موفقیت متصل شد.\nهر دو نقش به این ربات متصل هستند. برای ورود، نقش موردنظر را انتخاب کنید.\n\nاگر هنوز نقش دیگری را متصل نکرده‌اید، می‌توانید آن را هم از دکمه‌های اتصال اضافه کنید.`,
        {
          keyboard: [
            [{ text: BUTTONS.SELECT_ADMIN_ROLE }],
            [{ text: BUTTONS.SELECT_TEACHER_ROLE }],
            [{ text: BUTTONS.CONNECT_ADMIN }],
            [{ text: BUTTONS.CONNECT_TEACHER }]
          ], resize_keyboard: true, is_persistent: true
        }
      );
      await sendInlineUtilityButtons(token, message.chat.id, { moreFeaturesUrl: process.env.BALE_MORE_FEATURES_URL || "" });
    } else {
      await sendMessage(
        token, message.chat.id,
        `✅ حساب ${linkedAccount.role === "admin" ? "مدیر" : "معلم"} با موفقیت به ربات بله متصل شد.\nاز این پس اعلان‌ها و خلاصه‌های دستیار روزانه به همین حساب ارسال می‌شوند.\n\nبرای اتصال نقش دیگر نیز می‌توانید از دکمه اتصال مربوطه استفاده کنید.`,
        dailyAssistantMenu(linkedAccount.role, await getUserPurchaseState(pool, message.from.id))
      );
      await sendInlineUtilityButtons(token, message.chat.id, { moreFeaturesUrl: process.env.BALE_MORE_FEATURES_URL || "" });
    }
    return true;
  }

  return false;
}

// ---------------------------------------------
// پردازش پیام‌های کاربران
// ---------------------------------------------

async function handleMessage(pool, config, update, message) {
  if (!message?.from || !message?.chat) {
    return;
  }

  const userId = String(message.from.id);

  if (await captureOwnerInvoice(pool, config, update, message)) {
    return;
  }

  if (message.chat.type !== "private") {
    return;
  }

  await saveBotUser(pool, message.from);

  const text = String(message.text || "").trim();
  if (text === "/start") {
    await clearState(pool, userId);
  }
  const existingState = await getState(pool, userId);

  if (text === "/start" && userId !== String(config.ownerId)) {
    try {
      await resendApprovedCredentials(pool, config.token, userId, config.webhookBaseUrl);
    } catch (error) {
      console.error("Bale credential re-delivery error:", error);
      await sendMessage(config.token, userId,
        "⚠️ بازیابی مشخصات ورود در حال حاضر انجام نشد؛ اما منوی ربات در دسترس است. از گزینه اتصال حساب استفاده کنید یا برای بررسی خطا، زمان ارسال این پیام را به پشتیبانی بدهید.");
    }
  }

  // انتخاب نقش و دریافت رمز اتصال؛ نقش انتخاب‌شده با نقش رمز صادرشده تطبیق داده می‌شود.
  if (existingState?.state === "connection_enter_code") {
    if (text === BUTTONS.CONNECT_CANCEL || text === "/cancel") {
      await clearState(pool, userId);
      return sendMessage(config.token, userId, "عملیات اتصال لغو شد. برای شروع دوباره نوع حساب را انتخاب کنید.", accountConnectionMenu(await getUserPurchaseState(pool, userId)));
    }
    const expectedRole = existingState.data?.role;
    if (await handleAccountLinkCode(pool, config.token, message, text, expectedRole)) {
      return;
    }
    return sendMessage(config.token, userId, "⚠️ کد واردشده معتبر نیست. لطفاً کد ۶ رقمی تازه‌ای که از پنل دستیار روزانه تولید کرده‌اید ارسال کنید؛ ممکن است کد اشتباه یا منقضی شده باشد.");
  }

  if (!existingState && await handleAccountLinkCode(pool, config.token, message, text)) {
    return;
  }

  if (text === BUTTONS.CONNECT_ADMIN || text === BUTTONS.CONNECT_TEACHER) {
    const role = text === BUTTONS.CONNECT_ADMIN ? "admin" : "teacher";
    await setState(pool, userId, "connection_enter_code", { role });
    return sendMessage(config.token, userId, connectionInstruction(role), {
      keyboard: [[{ text: BUTTONS.CONNECT_CANCEL }]],
      resize_keyboard: true,
      is_persistent: true
    });
  }

  // هر شناسه بله می‌تواند هم‌زمان چند نقش (مدیر و معلم) داشته باشد.
  if (userId !== String(config.ownerId)) {
    const linkedActors = await getBaleLinkedActors(pool, userId);
    if (linkedActors.length) {
      if (text === BUTTONS.CONNECT_ADMIN || text === BUTTONS.CONNECT_TEACHER) {
        const role = text === BUTTONS.CONNECT_ADMIN ? "admin" : "teacher";
        await setState(pool, userId, "connection_enter_code", { role });
        return sendMessage(config.token, userId, connectionInstruction(role), {
          keyboard: [[{ text: BUTTONS.CONNECT_CANCEL }]], resize_keyboard: true, is_persistent: true
        });
      }
      if (text === BUTTONS.SELECT_ADMIN_ROLE || text === BUTTONS.SELECT_TEACHER_ROLE) {
        const role = text === BUTTONS.SELECT_ADMIN_ROLE ? "admin" : "teacher";
        const selectedActor = linkedActors.find(actor => actor.role === role);
        if (!selectedActor) {
          return sendMessage(config.token, userId,
            `⚠️ هنوز حساب ${role === "admin" ? "مدیر" : "معلم"} را متصل نکرده‌اید. ابتدا دکمه اتصال همان نقش را بزنید.`,
            dailyAssistantMenu(linkedActors[0].role, await getUserPurchaseState(pool, userId)));
        }
        await setActiveBaleActor(pool, userId, selectedActor);
        await clearState(pool, userId);
        return sendMessage(config.token, userId,
          `✅ نقش فعال شما تغییر کرد: ${role === "admin" ? "مدیر" : "معلم"}`, dailyAssistantMenu(role, await getUserPurchaseState(pool, userId)));
      }
      if (text === "/start") {
        await clearState(pool, userId);
        if (linkedActors.length > 1) {
          await sendMessage(config.token, userId,
            "🎓 به دستیار روزانه مدرسه خوش آمدید.\nهر دو نقش مدیر و معلم به این حساب بله متصل هستند. نقش موردنظر را انتخاب کنید:",
            { keyboard: [[{ text: BUTTONS.SELECT_ADMIN_ROLE }], [{ text: BUTTONS.SELECT_TEACHER_ROLE }], [{ text: BUTTONS.CONNECT_ADMIN }], [{ text: BUTTONS.CONNECT_TEACHER }], ...purchaseActionRows(await getUserPurchaseState(pool, userId))], resize_keyboard: true, is_persistent: true });
          return sendInlineUtilityButtons(config.token, userId, config);
        }
        const onlyActor = linkedActors[0];
        await setActiveBaleActor(pool, userId, onlyActor);
        await sendMessage(config.token, userId,
          `🎓 دستیار روزانه مدرسه\nنقش متصل‌شده: ${onlyActor.role === "admin" ? "مدیر" : "معلم"}`, dailyAssistantMenu(onlyActor.role, await getUserPurchaseState(pool, userId)));
        return sendInlineUtilityButtons(config.token, userId, config);
      }
      if (text === BUTTONS.BUY || text === BUTTONS.RENEW) {
        // مسیر خرید و تمدید اشتراک قبلی بدون تغییر باقی می‌ماند.
      } else {
        const linkedActor = await getActiveBaleActor(pool, userId, linkedActors);
        if (DAILY_MENU_BUTTONS.has(text) || /^\/daily_done_\d+$/.test(text) || /^\/daily_read_\d+$/.test(text) || /^\/(?:disableteacher|enableteacher)_\d+$/.test(text) || existingState?.state?.startsWith("daily_")) {
          try {
            return await handleDailyAssistantMenu(pool, config.token, userId, linkedActor, text, message, existingState);
          } catch (error) {
            console.error("Bale daily assistant menu error:", error);
            await clearState(pool, userId);
            return sendMessage(config.token, userId,
              `⚠️ انجام عملیات دستیار روزانه ناموفق بود.\n${error.message}`, dailyAssistantMenu(linkedActor.role, await getUserPurchaseState(pool, userId)));
          }
        }
      }
    }
  }

  // مالک از عضویت اجباری مستثنا است.
  if (userId === String(config.ownerId)) {
    if (text === "/cancel" || text === BUTTONS.CANCEL) {
      await clearState(pool, userId);

      return sendMessage(
        config.token,
        userId,
        "عملیات لغو شد.",
        ownerMenu()
      );
    }

    if (text === BUTTONS.BACK) {
      await clearState(pool, userId);

      return sendMessage(
        config.token,
        userId,
        "👑 به پنل مالک برگشتید.",
        ownerMenu()
      );
    }

    const currentState = await getState(pool, userId);

    if (
      text === BUTTONS.BUY &&
      currentState?.state === "owner_manager_panel"
    ) {
      await setState(
        pool,
        userId,
        "owner_test_school_name",
        {}
      );

      return sendMessage(
        config.token,
        userId,
        "🧪 نام مدرسه آزمایشی را وارد کنید:",
        managerTestMenu()
      );
    }

    if (
      text === BUTTONS.RENEW &&
      currentState?.state === "owner_manager_panel"
    ) {
      return sendMessage(
        config.token,
        userId,
        "🧪 آزمایش تمدید در این نسخه فعال نیست.\nبرای آزمایش ارسال فاکتور، خرید اشتراک را انتخاب کنید.",
        managerTestMenu()
      );
    }

    if (
      text === BUTTONS.HELP &&
      currentState?.state === "owner_manager_panel"
    ) {
      return sendMessage(
        config.token,
        userId,
        "این پنل فقط برای آزمایش تجربه مدیر و ارسال فاکتور است.",
        managerTestMenu()
      );
    }

    if (text === BUTTONS.OWNER_PANEL || text === "/owner") {
      await clearState(pool, userId);

      return sendMessage(
        config.token,
        userId,
        "👑 پنل مالک",
        ownerMenu()
      );
    }

    if (text === "/start") {
      await clearState(pool, userId);

      return sendMessage(
        config.token,
        userId,
        "👑 پنل مالک",
        ownerMenu()
      );
    }

    if (
      text.startsWith("/approve_") ||
      text.startsWith("/reject_") ||
      text.startsWith("/detail_") ||
      text.startsWith("/report_") ||
      text.startsWith("/reply_") ||
      text.startsWith("/review_") ||
      text.startsWith("/resolve_") ||
      text.startsWith("/suggestion_") ||
      text === "/suggestions" ||
      text === "/reports" ||
      text === "/schools" ||
      text === "/users" ||
      text === "/payments" ||
      text === "/renewals" ||
      text === "/deleteadmin" ||
      text === "/settings" ||
      text === "/broadcast" ||
      text === "/testinvoice" ||
      text === "/webhook_failed" ||
      text.startsWith("/webhook_retry_")
    ) {
      return handleOwnerCommand(
        pool,
        config.token,
        config,
        text,
        userId
      );
    }

    if (
      text === BUTTONS.SCHOOLS ||
      text === BUTTONS.USERS ||
      text === BUTTONS.PAYMENTS ||
      text === BUTTONS.RENEWALS ||
      text === BUTTONS.DELETE_ADMIN ||
      text === BUTTONS.OWNER_REPORTS ||
      text === BUTTONS.FEATURE_SUGGESTIONS ||
      text === BUTTONS.WEBHOOK_FAILED ||
      text === BUTTONS.SETTINGS ||
      text === BUTTONS.BROADCAST ||
      text === BUTTONS.MANAGER_PANEL ||
      text === BUTTONS.REQUIRED_CHANNELS ||
      text === BUTTONS.ADD_REQUIRED_CHANNEL ||
      text === BUTTONS.LIST_REQUIRED_CHANNELS ||
      text === BUTTONS.REMOVE_REQUIRED_CHANNEL ||
      text === BUTTONS.TOGGLE_REQUIRED_CHANNELS
    ) {
      return handleOwnerCommand(
        pool,
        config.token,
        config,
        text,
        userId
      );
    }

    const state = await getState(pool, userId);

    if (state) {
      return handleTextState(
        pool,
        config.token,
        config,
        message,
        state
      );
    }

    return;
  }

  // تمام کاربران عادی باید در کانال‌های اجباری عضو باشند.
  const membershipEnabled = await isRequiredMembershipEnabled(pool);
  const requiredChannels = await getRequiredChannels(pool);

  if (
    membershipEnabled &&
    requiredChannels.length > 0
  ) {
    const membership = await checkUserMembership(
      pool,
      config.token,
      userId
    );

    if (membership.technicalError) {
      await clearState(pool, userId);

      return showMembershipPrompt(
        pool,
        config.token,
        userId,
        { technicalError: true }
      );
    }

    if (!membership.allowed) {
      // اگر کاربر کانال را ترک کرده باشد، دسترسی دوباره قفل می‌شود.
      await clearState(pool, userId);

      return showMembershipPrompt(
        pool,
        config.token,
        userId,
        { notMember: true }
      );
    }
  }

  // شروع ربات برای کاربران
  if (text === "/start") {
    await clearState(pool, userId);
    const purchaseState = await getUserPurchaseState(pool, userId);
    const purchaseMessage = purchaseState.purchasePending
      ? "\n\n⏳ درخواست خرید قبلی شما در حال بررسی است."
      : purchaseState.hasPurchased
        ? "\n\n✅ اشتراک قبلاً برای این حساب خریداری شده است؛ برای خرید مجدد دکمه‌ای نمایش داده نمی‌شود و فقط تمدید در دسترس است."
        : "";

    await sendMessage(
      config.token,
      userId,
      "🎓 به ربات دستیار روزانه مدرسه خوش آمدید.\n\n" +
      "برای اتصال ربات به حساب خود، نوع حساب را انتخاب کنید:" + purchaseMessage,
      accountConnectionMenu(purchaseState)
    );
    return sendInlineUtilityButtons(config.token, userId, config);
  }

  if (text === "/cancel" || text === BUTTONS.CANCEL) {
    await clearState(pool, userId);

    return sendMessage(
      config.token,
      userId,
      "عملیات لغو شد.",
      mainMenu(await getUserPurchaseState(pool, userId))
    );
  }

  const state = await getState(pool, userId);

  if (state) {
    return handleTextState(
      pool,
      config.token,
      config,
      message,
      state
    );
  }

  if (text) {
    return handleUserMenu(
      pool,
      config.token,
      config,
      userId,
      text
    );
  }
}

async function handleGeneralCallback(pool, config, callbackQuery) {
  if (!callbackQuery?.id || !callbackQuery?.from) return;
  const userId = String(callbackQuery.from.id);
  const data = String(callbackQuery.data || "");
  try {
    await baleRequest(config.token, "answerCallbackQuery", { callback_query_id: callbackQuery.id });
  } catch (error) {
    console.error("General callback answer error:", error.message);
  }
  if (data === "start_feedback") {
    await setState(pool, userId, "feedback_category", {});
    return sendMessage(config.token, userId, "نوع گزارش یا پیشنهاد را انتخاب کنید:", feedbackCategoryMenu());
  }
  if (data === "more_features") {
    if (config.moreFeaturesUrl) {
      return sendMessage(config.token, userId, "برای ورود به سایت امکانات بیشتر روی پیوند زیر بزنید:", {
        inline_keyboard: [[{ text: "🚀 ورود به امکانات بیشتر", url: config.moreFeaturesUrl }]]
      });
    }
    return sendMessage(config.token, userId, "🌐 سایت امکانات بیشتر هنوز راه‌اندازی نشده است. پس از آماده‌شدن سایت، همین دکمه شما را به آن منتقل می‌کند.");
  }
}

// ---------------------------------------------
// دریافت پیام کانال و اعلام شناسه به مالک
// ---------------------------------------------

async function handleChannelPost(config, channelPost) {
  if (!channelPost?.chat?.id) {
    return;
  }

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
    `این شناسه را می‌توانید در بخش عضویت اجباری ثبت کنید.`,
    ownerMenu()
  );
}

// ---------------------------------------------
// ساخت Router
// ---------------------------------------------

export function createBaleRouter({ ownerSecret, pool }) {
  if (!pool) {
    throw new Error("pool دیتابیس ارسال نشده است.");
  }

  if (!ownerSecret) {
    throw new Error("OWNER_SECRET تنظیم نشده است.");
  }

  const router = express.Router();

  let config;
  try {
    config = getConfig();
  } catch (error) {
    // بله یک اتصال اختیاری است؛ نبود تنظیمات آن نباید اجرای وب‌اپ مدرسه را متوقف کند.
    console.warn("[Bale] Integration disabled:", error.message);

    const unavailable = (_req, res) => res.status(503).json({
      ok: false,
      connected: false,
      error: "اتصال ربات بله در حال حاضر پیکربندی نشده است. سرویس اصلی مدرسه فعال می‌ماند."
    });

    router.all("/api/owner/bale/status", unavailable);
    router.all("/api/owner/bale/connect", unavailable);
    router.all("/api/owner/bale/disconnect", unavailable);
    router.all("/api/bale/webhook/:secret", unavailable);

    return router;
  }

  const dbReady = createTables(pool);

  let webhookQueueRunning = false;

  async function processWebhookUpdate(update) {
    if (update.message) {
      await handleMessage(pool, config, update, update.message);
      return;
    }

    if (update.channel_post) {
      await handleChannelPost(config, update.channel_post);
      return;
    }

    if (update.callback_query) {
      if (update.callback_query.data === MEMBERSHIP_CALLBACK) {
        await handleMembershipCallback(pool, config, update.callback_query);
      } else {
        await handleGeneralCallback(pool, config, update.callback_query);
      }
    }
  }

  async function processNextWebhookUpdate() {
    await dbReady;

    await pool.query(`
      UPDATE bale_webhook_updates
         SET status = 'pending',
             locked_at = NULL,
             next_attempt_at = NOW(),
             updated_at = NOW()
       WHERE status = 'processing'
         AND locked_at < NOW() - INTERVAL '3 minutes'
    `);

    const claimed = await pool.query(`
      WITH candidate AS (
        SELECT update_id
          FROM bale_webhook_updates
         WHERE status = 'pending'
           AND next_attempt_at <= NOW()
         ORDER BY received_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
      )
      UPDATE bale_webhook_updates AS queued
         SET status = 'processing',
             attempts = queued.attempts + 1,
             locked_at = NOW(),
             updated_at = NOW()
        FROM candidate
       WHERE queued.update_id = candidate.update_id
      RETURNING queued.update_id, queued.payload, queued.attempts
    `);

    if (!claimed.rows.length) return false;

    const item = claimed.rows[0];
    const heartbeat = setInterval(() => {
      pool.query(
        `UPDATE bale_webhook_updates
            SET locked_at = NOW(), updated_at = NOW()
          WHERE update_id = $1 AND status = 'processing'`,
        [item.update_id]
      ).catch(error => {
        console.error("Bale webhook lease refresh failed:", error?.message || error);
      });
    }, 30_000);
    heartbeat.unref?.();

    try {
      await processWebhookUpdate(item.payload || {});

      await pool.query(
        `UPDATE bale_webhook_updates
            SET status = 'completed',
                processed_at = NOW(),
                locked_at = NULL,
                last_error = NULL,
                updated_at = NOW()
          WHERE update_id = $1 AND status = 'processing'`,
        [item.update_id]
      );
    } catch (error) {
      const attempts = Number(item.attempts || 1);
      const terminal = attempts >= 10;
      const delaySeconds = Math.min(900, 15 * (2 ** Math.max(0, attempts - 1)));

      await pool.query(
        `UPDATE bale_webhook_updates
            SET status = $2,
                next_attempt_at = CASE
                  WHEN $2 = 'pending' THEN NOW() + ($3 * INTERVAL '1 second')
                  ELSE next_attempt_at
                END,
                locked_at = NULL,
                last_error = LEFT($4, 2000),
                updated_at = NOW()
          WHERE update_id = $1 AND status = 'processing'`,
        [
          item.update_id,
          terminal ? 'failed' : 'pending',
          delaySeconds,
          String(error?.stack || error?.message || error)
        ]
      );

      console.error("Bale webhook update processing failed:", {
        updateId: String(item.update_id),
        attempt: attempts,
        terminal,
        message: error?.message || String(error)
      });
    } finally {
      clearInterval(heartbeat);
    }

    return true;
  }

  async function drainWebhookQueue() {
    if (webhookQueueRunning) return;
    webhookQueueRunning = true;

    try {
      while (await processNextWebhookUpdate()) {
        // صف تا وقتی Update آماده وجود دارد تخلیه می‌شود.
      }
    } catch (error) {
      console.error("Bale webhook queue error:", error?.message || error);
    } finally {
      webhookQueueRunning = false;
    }
  }

  router.post("/api/owner/bale/status", async (req, res) => {
    try {
      if (!safeCompare(req.headers["x-owner-secret"], ownerSecret)) {
        return res.status(403).json({
          ok: false,
          error: "دسترسی غیرمجاز"
        });
      }

      const [me, webhook] = await Promise.all([
        baleRequest(config.token, "getMe"),
        baleRequest(config.token, "getWebhookInfo")
      ]);

      res.json({
        ok: true,
        connected: true,
        webhookActive: Boolean(webhook?.url),
        bot: me,
        webhook
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        connected: false,
        error: error.message
      });
    }
  });

  router.post("/api/owner/bale/connect", async (req, res) => {
    try {
      if (!safeCompare(req.headers["x-owner-secret"], ownerSecret)) {
        return res.status(403).json({
          ok: false,
          error: "دسترسی غیرمجاز"
        });
      }

      await dbReady;

      const webhookUrl =
        `${config.webhookBaseUrl.replace(/\/+$/, "")}` +
        `/api/bale/webhook/${config.webhookSecret}`;

      const result = await baleRequest(
        config.token,
        "setWebhook",
        { url: webhookUrl }
      );

      res.json({
        ok: true,
        result,
        webhookUrl
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: error.message
      });
    }
  });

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

      res.json({
        ok: true,
        result
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: error.message
      });
    }
  });

  router.post("/api/bale/webhook/:secret", async (req, res) => {
    if (!safeCompare(req.params.secret, config.webhookSecret)) {
      return res.status(403).json({ ok: false });
    }

    const update = req.body || {};
    const updateId = Number(update.update_id);

    if (!Number.isSafeInteger(updateId) || updateId < 0) {
      return res.status(400).json({
        ok: false,
        error: "شناسه Update بله نامعتبر است."
      });
    }

    try {
      await dbReady;

      await pool.query(
        `INSERT INTO bale_webhook_updates (update_id, payload)
         VALUES ($1, $2::jsonb)
         ON CONFLICT (update_id) DO NOTHING`,
        [updateId, JSON.stringify(update)]
      );

      res.status(200).json({ ok: true });

      drainWebhookQueue().catch(error => {
        console.error("Bale webhook queue trigger error:", error?.message || error);
      });
    } catch (error) {
      console.error("Bale webhook persistence error:", {
        updateId: String(updateId),
        message: error?.message || String(error)
      });

      if (!res.headersSent) {
        res.status(503).json({
          ok: false,
          error: "ذخیره پیام دریافتی موقتاً ناموفق بود."
        });
      }
    }
  });

  const webhookQueueTimer = setInterval(() => {
    drainWebhookQueue().catch(error => {
      console.error("Bale webhook queue timer error:", error?.message || error);
    });
  }, 5000);
  webhookQueueTimer.unref?.();

  dbReady.then(() => drainWebhookQueue()).catch(error => {
    console.error(
      "Bale database initialization error:",
      error
    );
  });

  return router;
}

// آداپتورهای امن مورد استفاده زمان‌بند دستیار روزانه
export async function sendBaleNotification(chatId, text) {
  const config = getConfig();
  return sendMessage(config.token, String(chatId), String(text));
}

export async function notifyOwnerAboutFeatureSuggestion(pool, suggestion) {
  try {
    const config=getConfig();
    const school=await pool.query("SELECT school_name FROM admins WHERE id=$1",[String(suggestion.schoolId)]);
    const schoolName=school.rows[0]?.school_name || "نامشخص";
    const roleLabel=({admin:"مدیر",teacher:"معلم",student:"دانش‌آموز"})[suggestion.role] || "کاربر";
    const message="🆕 پیشنهاد قابلیت جدید ثبت شد\n\nشناسه: #"+suggestion.id+"\nمدرسه: "+String(schoolName).slice(0,100)+" (شناسه "+suggestion.schoolId+")\nثبت‌کننده: "+roleLabel+"\nعنوان: "+String(suggestion.title||"").slice(0,120)+"\nدسته: "+String(suggestion.category||"general")+"\n\nبرای مشاهده: /suggestion_"+suggestion.id+"\nفهرست همه پیشنهادها: /suggestions";
    await sendMessage(config.token,String(config.ownerId),message,ownerMenu());
    return true;
  } catch(error) {
    console.error("Owner feature suggestion notification failed:",error?.message||error);
    return false;
  }
}

export async function resolveBaleChatId(pool, { userId, schoolId, role }) {
  const result = await pool.query(
    `SELECT l.bale_chat_id
       FROM bale_account_links l
      WHERE l.user_id = $1
        AND l.school_id = $2
        AND l.role = $3
        AND (l.role='admin' OR EXISTS (
          SELECT 1 FROM teachers t
          WHERE t.id::text=l.user_id AND t.admin_id=l.school_id
            AND COALESCE(t.is_active, TRUE)=TRUE
        ))
      LIMIT 1`,
    [String(userId), String(schoolId), String(role)]
  );

  return result.rows[0]?.bale_chat_id || null;
}
