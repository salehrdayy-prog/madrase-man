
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

const BUTTONS = {
  BUY: "🛒 خرید اشتراک",
  RENEW: "🔄 تمدید اشتراک",
  CONNECT_ADMIN: "🔗 اتصال ربات به حساب مدیر",
  CONNECT_TEACHER: "👨‍🏫 اتصال ربات به حساب معلم",
  CONNECT_CANCEL: "❌ انصراف از اتصال",
  SELECT_ADMIN_ROLE: "👑 ورود با نقش مدیر",
  SELECT_TEACHER_ROLE: "👨‍🏫 ورود با نقش معلم",
  HELP: "📌 راهنمای خرید",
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
  DAILY_TASKS: "📌 وظایف",
  DAILY_SCHEDULE: "📚 برنامه کلاسی",
  DAILY_REPORTS: "📊 گزارش‌ها",
  DAILY_SETTINGS: "⚙️ تنظیمات و یادآوری‌ها",
  DAILY_ANNOUNCEMENTS: "📣 اعلام‌ها",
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
    reportChannelId: process.env.BALE_REPORT_CHANNEL_ID || ""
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

// کیبورد مدیر
function mainMenu() {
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
        { text: BUTTONS.CANCEL }
      ]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

// منوی شروع و انتخاب نوع حساب برای اتصال ربات
function accountConnectionMenu() {
  return {
    keyboard: [
      [{ text: BUTTONS.CONNECT_ADMIN }],
      [{ text: BUTTONS.CONNECT_TEACHER }],
      [{ text: BUTTONS.HELP }]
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
function dailyAssistantMenu(role = "admin") {
  const keyboard = [
    [{ text: BUTTONS.DAILY_WORKSPACE }, { text: BUTTONS.DAILY_CALENDAR }],
    [{ text: BUTTONS.DAILY_TASKS }, { text: BUTTONS.DAILY_SCHEDULE }],
    [{ text: BUTTONS.DAILY_REPORTS }, { text: BUTTONS.DAILY_SETTINGS }],
    [{ text: BUTTONS.DAILY_ANNOUNCEMENTS }, { text: BUTTONS.DAILY_LINK }],
    [{ text: BUTTONS.DAILY_HELP }],
    // دکمه‌های اتصال همیشه در کیبورد اصلی باقی می‌مانند تا کاربر بتواند
    // نقش دوم را هم وصل کند؛ اتصال نقش موجود قطع نخواهد شد.
    [{ text: BUTTONS.CONNECT_ADMIN }],
    [{ text: BUTTONS.CONNECT_TEACHER }],
    // انتخاب نقش فعال برای حساب‌هایی که هر دو نقش را متصل کرده‌اند.
    [{ text: BUTTONS.SELECT_ADMIN_ROLE }, { text: BUTTONS.SELECT_TEACHER_ROLE }],
    [{ text: BUTTONS.BUY }, { text: BUTTONS.RENEW }]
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
  BUTTONS.DAILY_WORKSPACE, BUTTONS.DAILY_CALENDAR, BUTTONS.DAILY_TASKS,
  BUTTONS.DAILY_SCHEDULE, BUTTONS.DAILY_REPORTS, BUTTONS.DAILY_SETTINGS,
  BUTTONS.DAILY_ANNOUNCEMENTS, BUTTONS.DAILY_LINK, BUTTONS.DAILY_HELP,
  BUTTONS.DAILY_ADD_TASK, BUTTONS.DAILY_ADD_EVENT,
  BUTTONS.DAILY_SEND_ANNOUNCEMENT, BUTTONS.DAILY_TOGGLE_MORNING,
  BUTTONS.DAILY_TOGGLE_REMINDER, BUTTONS.DAILY_TOGGLE_EVENING,
  BUTTONS.DAILY_TOGGLE_ATTENDANCE, BUTTONS.DAILY_BACK
]);

function todayIso() {
  return new Date().toISOString().slice(0, 10);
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
    dailyAssistantMenu(actor.role));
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
  const from = todayIso();
  const toDate = new Date(`${from}T12:00:00Z`);
  toDate.setUTCDate(toDate.getUTCDate() + 30);
  const to = toDate.toISOString().slice(0, 10);
  const events = await getCalendarEvents(pool, actor, { from, to });
  const lines = events.slice(0, 25).map(event =>
    `• ${formatDateTime(event.starts_at)} | ${event.title}${event.class_name ? ` (${event.class_name})` : ""}${event.description ? `\n  ${event.description}` : ""}`
  );
  const keyboard = actor.role === "admin"
    ? { keyboard: [[{ text: BUTTONS.DAILY_ADD_EVENT }], [{ text: BUTTONS.DAILY_BACK }]], resize_keyboard: true, is_persistent: true }
    : dailySubMenu(actor.role);
  return sendMessage(token, userId,
    `🗓 تقویم مدرسه\nرویدادهای ۳۰ روز آینده:\n\n${lines.join("\n\n") || "رویدادی برای این بازه ثبت نشده است."}`,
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
    `${item.read_at ? "📖" : "🔔"} #${item.id} ${item.title}\n${item.message}`
  );
  const keyboard = actor.role === "admin"
    ? { keyboard: [[{ text: BUTTONS.DAILY_SEND_ANNOUNCEMENT }], [{ text: BUTTONS.DAILY_BACK }]], resize_keyboard: true, is_persistent: true }
    : dailySubMenu(actor.role);
  return sendMessage(token, userId,
    `📣 اعلام‌ها و اعلان‌های مدرسه\n\n${lines.join("\n\n") || "اعلان ارسال‌شده‌ای برای نمایش وجود ندارد."}`,
    keyboard);
}

async function handleDailyAssistantState(pool, token, userId, actor, message, state) {
  const text = String(message.text || "").trim();
  const data = state.data || {};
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
    return sendMessage(token, userId, `✅ وظیفه «${task.title}» با شناسه ${task.id} ثبت شد.`, dailyAssistantMenu(actor.role));
  }
  if (state.state === "daily_announcement_title") {
    if (actor.role !== "admin") { await clearState(pool, userId); return sendMessage(token, userId, "ارسال اعلام همگانی فقط برای مدیر مجاز است.", dailyAssistantMenu(actor.role)); }
    if (!text || text.length > 180) return sendMessage(token, userId, "عنوان اعلام را معتبر وارد کنید.");
    await setState(pool, userId, "daily_announcement_message", { title: text });
    return sendMessage(token, userId, "متن اعلام مدرسه را وارد کنید:");
  }
  if (state.state === "daily_announcement_message") {
    const result = await broadcastSchoolNotification(pool, actor, { title: data.title, message: text, includeAdmin: true });
    await clearState(pool, userId);
    return sendMessage(token, userId, `✅ اعلام مدرسه ثبت شد و برای ${result.recipients} معلم در صف اعلان قرار گرفت.`, dailyAssistantMenu(actor.role));
  }
  if (state.state === "daily_event_title") {
    if (actor.role !== "admin") { await clearState(pool, userId); return sendMessage(token, userId, "ثبت رویداد تقویم فقط برای مدیر مجاز است.", dailyAssistantMenu(actor.role)); }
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
    return sendMessage(token, userId, `✅ رویداد «${event.title}» در تقویم مدرسه ثبت شد.`, dailyAssistantMenu(actor.role));
  }
  return false;
}

async function handleDailyAssistantMenu(pool, token, userId, actor, text, message, state) {
  if (text === "/cancel" || text === BUTTONS.CANCEL || text === BUTTONS.DAILY_BACK) {
    await clearState(pool, userId);
    return sendMessage(token, userId, "به منوی دستیار روزانه برگشتید.", dailyAssistantMenu(actor.role));
  }
  if (state?.state?.startsWith("daily_")) {
    return handleDailyAssistantState(pool, token, userId, actor, message, state);
  }
  if (text === "/start") {
    await clearState(pool, userId);
    return sendMessage(token, userId,
      `🎓 دستیار روزانه مدرسه\nنقش متصل‌شده: ${actor.role === "admin" ? "مدیر" : "معلم"}\nاز منوی زیر استفاده کنید.`,
      dailyAssistantMenu(actor.role));
  }
  if (text === BUTTONS.DAILY_WORKSPACE) return showDailyWorkspace(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_CALENDAR) return showDailyCalendar(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_TASKS) return showDailyTasks(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_SCHEDULE) return showDailySchedule(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_REPORTS) return showDailyReports(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_SETTINGS) return showDailySettings(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_ANNOUNCEMENTS) return showDailyAnnouncements(pool, token, userId, actor);
  if (text === BUTTONS.DAILY_LINK) {
    const result = await pool.query("SELECT updated_at FROM bale_account_links WHERE school_id=$1 AND user_id=$2 AND role=$3 LIMIT 1", [actor.schoolId, actor.userId, actor.role]);
    return sendMessage(token, userId,
      `🔗 اتصال بله فعال است.\nنقش: ${actor.role === "admin" ? "مدیر" : "معلم"}\nآخرین به‌روزرسانی اتصال: ${result.rows[0]?.updated_at ? formatDateTime(result.rows[0].updated_at) : "ثبت نشده"}\n\nبرای انتقال اتصال به حساب بله دیگر، ابتدا از پنل سایت کد اتصال تازه دریافت کنید.`,
      dailyAssistantMenu(actor.role));
  }
  if (text === BUTTONS.DAILY_HELP || text === "/dailyhelp") {
    return sendMessage(token, userId,
      "❔ راهنمای دستیار روزانه\n\n🗂 میز کار: خلاصه وضعیت امروز\n🗓 تقویم: رویدادهای مدرسه\n📌 وظایف: مشاهده و ثبت وظیفه\n📚 برنامه کلاسی: برنامه امروز\n📊 گزارش‌ها: گزارش روزانه و عملکرد معلمان\n⚙️ تنظیمات: خلاصه‌ها و یادآوری‌ها\n📣 اعلام‌ها: مشاهده اعلان‌ها و ارسال اعلام (مدیر)\n🔗 اتصال بله: وضعیت اتصال حساب\n\nبرای تکمیل وظیفه از دستور /daily_done_شناسه استفاده کنید.",
      dailyAssistantMenu(actor.role));
  }
  if (text === BUTTONS.DAILY_ADD_TASK) {
    await setState(pool, userId, "daily_task_title", {});
    return sendMessage(token, userId, "عنوان وظیفه جدید را وارد کنید:");
  }
  if (text === BUTTONS.DAILY_ADD_EVENT) {
    if (actor.role !== "admin") return sendMessage(token, userId, "ثبت رویداد تقویم فقط برای مدیر مجاز است.", dailyAssistantMenu(actor.role));
    await setState(pool, userId, "daily_event_title", {});
    return sendMessage(token, userId, "عنوان رویداد مدرسه را وارد کنید:");
  }
  if (text === BUTTONS.DAILY_SEND_ANNOUNCEMENT) {
    if (actor.role !== "admin") return sendMessage(token, userId, "ارسال اعلام همگانی فقط برای مدیر مجاز است.", dailyAssistantMenu(actor.role));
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
    if (actor.role !== "teacher") return sendMessage(token, userId, "این یادآور مخصوص معلمان است.", dailyAssistantMenu(actor.role));
    const settings = await getAttendanceReminderSettings(pool, actor);
    const updated = await updateAttendanceReminderSettings(pool, actor, { enabled: !settings.enabled, reminderTime: String(settings.reminder_time).slice(0,5), weekdays: settings.weekdays });
    return sendMessage(token, userId, `✅ یادآور حضور و غیاب ${updated.enabled ? "روشن" : "خاموش"} شد.`, dailyAssistantMenu(actor.role));
  }
  const doneMatch = text.match(/^\/daily_done_(\d+)$/);
  if (doneMatch) {
    const task = await completeDailyTask(pool, actor, Number(doneMatch[1]));
    return sendMessage(token, userId, `✅ وظیفه شماره ${task.id} تکمیل شد.`, dailyAssistantMenu(actor.role));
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
      mainMenu()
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
    mainMenu()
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

    await setState(
      pool,
      userId,
      "waiting_receipt",
      { requestId }
    );

    await sendMessage(
      token,
      userId,
      `فاکتور اشتراک به مبلغ ${PRICE_TOMAN.toLocaleString("en-US")} تومان ارسال شد.\n\n` +
      "پس از پرداخت، تصویر یا فایل رسید را همین‌جا ارسال کنید."
    );

    console.log("Invoice forwarded successfully:", requestId);

    return true;
  } catch (error) {
    console.error("Invoice forwarding failed:", error);

    await sendMessage(
      token,
      userId,
      `ارسال فاکتور با خطا مواجه شد.\n${error.message}`
    );

    return false;
  }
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

  return sendInvoiceToUser(
    pool,
    token,
    userId,
    result.rows[0].id
  );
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

  const expiry = admin.subscription_expires_at
    ? new Date(admin.subscription_expires_at).toLocaleDateString("fa-IR")
    : "ثبت نشده";

  if (request.request_type === "buy") {
    await sendAndPinMessage(
      token,
      request.bale_user_id,
      `✅ خرید اشتراک تأیید شد.\n\n` +
      `مدرسه: ${admin.school_name}\n` +
      `نام کاربری: ${admin.username}\n` +
      `رمز عبور موقت: ${temporaryPassword}\n` +
      `کد اشتراک: ${admin.subscription_code}\n` +
      `اعتبار تا: ${expiry}\n\n` +
      "اطلاعات ورود را در جای امن نگهداری کنید.",
      mainMenu()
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
      mainMenu()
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
    mainMenu()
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

async function handleUserMenu(pool, token, userId, text) {
  if (text === BUTTONS.HELP || text === "/help") {
    return sendMessage(
      token,
      userId,
      "راهنمای خرید:\n\n" +
      "۱. خرید اشتراک را انتخاب کنید.\n" +
      "۲. نام مدرسه و نام کاربری را وارد کنید.\n" +
      "۳. فاکتور برای شما ارسال می‌شود.\n" +
      "۴. پس از پرداخت، رسید را ارسال کنید.\n" +
      "۵. پس از تأیید مالک، اشتراک فعال می‌شود.\n\n" +
      "مبلغ اشتراک سالانه: ۱۵۰ هزار تومان",
      mainMenu()
    );
  }

  if (text === BUTTONS.BUY || text === "/buy") {
    await setState(pool, userId, "buy_school_name", {});

    return sendMessage(
      token,
      userId,
      "🏫 نام مدرسه را وارد کنید:",
      mainMenu()
    );
  }

  if (text === BUTTONS.RENEW || text === "/renew") {
    await setState(pool, userId, "renew_code", {});

    return sendMessage(
      token,
      userId,
      "🔑 کد اشتراک مدرسه را وارد کنید:",
      mainMenu()
    );
  }
}

// ---------------------------------------------
// رسید پرداخت
// ---------------------------------------------

async function handleReceipt(pool, token, config, message, state) {
  const userId = String(message.from.id);
  const requestId = Number(state.data?.requestId);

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
      mainMenu()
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
      normalizeMessageId(message.message_id),
      type,
      userId
    ]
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
    "📨 رسید شما دریافت شد. پس از بررسی مالک، نتیجه اطلاع داده می‌شود.",
    mainMenu()
  );

  await notifyOwnerAboutReceipt(
    pool,
    token,
    requestId,
    config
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
        mainMenu()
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
      mainMenu()
    );
  }

  if (state.state === "buy_username") {
    const username = text.replace(/^@/, "");

    if (!/^[\p{L}\p{N}_.-]{3,50}$/u.test(username)) {
      return sendMessage(
        token,
        userId,
        "نام کاربری باید ۳ تا ۵۰ کاراکتر و شامل حروف یا اعداد باشد.",
        mainMenu()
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
        mainMenu()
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
        mainMenu()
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
        mainMenu()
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
        mainMenu()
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
        "SELECT id FROM admins WHERE id = $1",
        [linkCode.user_id]
      );
    } else {
      accountCheck = await client.query(
        "SELECT id FROM teachers WHERE id = $1 AND admin_id = $2",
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
    } else {
      await sendMessage(
        token, message.chat.id,
        `✅ حساب ${linkedAccount.role === "admin" ? "مدیر" : "معلم"} با موفقیت به ربات بله متصل شد.\nاز این پس اعلان‌ها و خلاصه‌های دستیار روزانه به همین حساب ارسال می‌شوند.\n\nبرای اتصال نقش دیگر نیز می‌توانید از دکمه اتصال مربوطه استفاده کنید.`,
        dailyAssistantMenu(linkedAccount.role)
      );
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
  const existingState = await getState(pool, userId);

  // انتخاب نقش و دریافت رمز اتصال؛ نقش انتخاب‌شده با نقش رمز صادرشده تطبیق داده می‌شود.
  if (existingState?.state === "connection_enter_code") {
    if (text === BUTTONS.CONNECT_CANCEL || text === "/cancel") {
      await clearState(pool, userId);
      return sendMessage(config.token, userId, "عملیات اتصال لغو شد. برای شروع دوباره نوع حساب را انتخاب کنید.", accountConnectionMenu());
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
            dailyAssistantMenu(linkedActors[0].role));
        }
        await setActiveBaleActor(pool, userId, selectedActor);
        await clearState(pool, userId);
        return sendMessage(config.token, userId,
          `✅ نقش فعال شما تغییر کرد: ${role === "admin" ? "مدیر" : "معلم"}`, dailyAssistantMenu(role));
      }
      if (text === "/start") {
        await clearState(pool, userId);
        if (linkedActors.length > 1) {
          return sendMessage(config.token, userId,
            "🎓 به دستیار روزانه مدرسه خوش آمدید.\nهر دو نقش مدیر و معلم به این حساب بله متصل هستند. نقش موردنظر را انتخاب کنید:",
            { keyboard: [[{ text: BUTTONS.SELECT_ADMIN_ROLE }], [{ text: BUTTONS.SELECT_TEACHER_ROLE }], [{ text: BUTTONS.CONNECT_ADMIN }], [{ text: BUTTONS.CONNECT_TEACHER }]], resize_keyboard: true, is_persistent: true });
        }
        const onlyActor = linkedActors[0];
        await setActiveBaleActor(pool, userId, onlyActor);
        return sendMessage(config.token, userId,
          `🎓 دستیار روزانه مدرسه\nنقش متصل‌شده: ${onlyActor.role === "admin" ? "مدیر" : "معلم"}`, dailyAssistantMenu(onlyActor.role));
      }
      if (text === BUTTONS.BUY || text === BUTTONS.RENEW) {
        // مسیر خرید و تمدید اشتراک قبلی بدون تغییر باقی می‌ماند.
      } else {
        const linkedActor = await getActiveBaleActor(pool, userId, linkedActors);
        if (DAILY_MENU_BUTTONS.has(text) || /^\/daily_done_\d+$/.test(text) || existingState?.state?.startsWith("daily_")) {
          try {
            return await handleDailyAssistantMenu(pool, config.token, userId, linkedActor, text, message, existingState);
          } catch (error) {
            console.error("Bale daily assistant menu error:", error);
            await clearState(pool, userId);
            return sendMessage(config.token, userId,
              `⚠️ انجام عملیات دستیار روزانه ناموفق بود.\n${error.message}`, dailyAssistantMenu(linkedActor.role));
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
      text === "/schools" ||
      text === "/users" ||
      text === "/payments" ||
      text === "/renewals" ||
      text === "/deleteadmin" ||
      text === "/settings" ||
      text === "/broadcast" ||
      text === "/testinvoice"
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

    return sendMessage(
      config.token,
      userId,
      "🎓 به ربات دستیار روزانه مدرسه خوش آمدید.\n\n" +
      "برای اتصال ربات به حساب خود، نوع حساب را انتخاب کنید:",
      accountConnectionMenu()
    );
  }

  if (text === "/cancel" || text === BUTTONS.CANCEL) {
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
      userId,
      text
    );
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

  const config = getConfig();
  const router = express.Router();

  const dbReady = createTables(pool);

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

    // پاسخ سریع به وب‌هوک
    res.status(200).json({ ok: true });

    try {
      await dbReady;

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

      if (update.channel_post) {
        await handleChannelPost(
          config,
          update.channel_post
        );

        return;
      }

      // پردازش دکمه شیشه‌ای بررسی عضویت
      if (update.callback_query) {
        await handleMembershipCallback(
          pool,
          config,
          update.callback_query
        );

        return;
      }
    } catch (error) {
      console.error(
        "Bale webhook processing error:",
        error
      );
    }
  });

  dbReady.catch(error => {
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

export async function resolveBaleChatId(pool, { userId, schoolId, role }) {
  const result = await pool.query(
    `SELECT bale_chat_id
       FROM bale_account_links
      WHERE user_id = $1
        AND school_id = $2
        AND role = $3
      LIMIT 1`,
    [String(userId), String(schoolId), String(role)]
  );

  return result.rows[0]?.bale_chat_id || null;
}
