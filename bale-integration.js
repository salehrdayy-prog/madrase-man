
import express from "express";
import crypto from "crypto";

function safeCompare(a, b) {
  const aBuf = Buffer.from(String(a || ""));
  const bBuf = Buffer.from(String(b || ""));

  if (aBuf.length !== bBuf.length) return false;

  return crypto.timingSafeEqual(aBuf, bBuf);
}

function getConfig() {
  const token = process.env.BALE_BOT_TOKEN;
  const webhookSecret = process.env.BALE_WEBHOOK_SECRET;
  const ownerId = String(process.env.BALE_OWNER_ID || "").trim();

  const baseUrl = (
    process.env.BALE_WEBHOOK_BASE_URL ||
    "https://madrase-man.onrender.com"
  ).replace(/\/+$/, "");

  if (!token || !webhookSecret) {
    throw new Error("تنظیمات ربات بله در Render کامل نیست");
  }

  if (webhookSecret.length < 32) {
    throw new Error("کلید Webhook باید حداقل ۳۲ کاراکتر باشد");
  }

  if (!baseUrl.startsWith("https://")) {
    throw new Error("آدرس Webhook باید HTTPS باشد");
  }

  return {
    token,
    webhookSecret,
    ownerId,
    webhookUrl: `${baseUrl}/api/bale/webhook/${webhookSecret}`
  };
}

async function baleRequest(token, method, body = {}) {
  const url = `https://tapi.bale.ai/bot${token}/${method}`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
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

// بررسی رمز پنل مالک سایت
function verifyOwner(req, res, ownerSecret) {
  const supplied = String(req.body?.ownerSecret || "").trim();

  if (!ownerSecret || !safeCompare(supplied, ownerSecret)) {
    res.status(403).json({
      ok: false,
      error: "رمز مالک اشتباه است"
    });

    return false;
  }

  return true;
}

// منوی پنل مالک
function ownerMenu() {
  return (
    "👑 پنل مدیریت مالک\n\n" +
    "به پنل اختصاصی مدیریت ربات خوش آمدید.\n\n" +
    "🏫 /schools - آمار مدارس\n" +
    "👥 /users - آمار کاربران\n" +
    "💳 /payments - درخواست‌های خرید\n" +
    "🔄 /renewals - درخواست‌های تمدید\n" +
    "📢 /broadcast - پیام همگانی\n" +
    "⚙️ /settings - تنظیمات ربات\n\n" +
    "برای خروج از پنل، /start را ارسال کنید."
  );
}

export function createBaleRouter({ ownerSecret }) {
  const router = express.Router();

  // بررسی وضعیت اتصال
  router.post("/api/owner/bale/status", async (req, res) => {
    if (!verifyOwner(req, res, ownerSecret)) return;

    try {
      const config = getConfig();

      const [bot, webhook] = await Promise.all([
        baleRequest(config.token, "getMe"),
        baleRequest(config.token, "getWebhookInfo")
      ]);

      res.json({
        ok: true,
        connected: webhook?.url === config.webhookUrl,
        bot: {
          name: bot?.first_name || "ربات بله",
          username: bot?.username || null
        },
        pendingUpdates: webhook?.pending_update_count || 0,
        lastError: webhook?.last_error_message || null
      });

    } catch (error) {
      console.error("Bale status error:", error.message);

      res.status(400).json({
        ok: false,
        connected: false,
        error: error.message
      });
    }
  });

  // اتصال ربات
  router.post("/api/owner/bale/connect", async (req, res) => {
    if (!verifyOwner(req, res, ownerSecret)) return;

    try {
      const config = getConfig();

      const bot = await baleRequest(config.token, "getMe");

      const result = await baleRequest(config.token, "setWebhook", {
        url: config.webhookUrl
      });

      if (result !== true) {
        throw new Error("بله اتصال Webhook را تأیید نکرد");
      }

      console.log("Bale webhook connected successfully");

      res.json({
        ok: true,
        connected: true,
        bot: {
          name: bot?.first_name || "ربات بله",
          username: bot?.username || null
        },
        message: "ربات با موفقیت متصل شد"
      });

    } catch (error) {
      console.error("Bale connect error:", error.message);

      res.status(400).json({
        ok: false,
        error: error.message
      });
    }
  });

  // قطع اتصال ربات
  router.post("/api/owner/bale/disconnect", async (req, res) => {
    if (!verifyOwner(req, res, ownerSecret)) return;

    try {
      const config = getConfig();

      await baleRequest(config.token, "deleteWebhook");

      console.log("Bale webhook disconnected");

      res.json({
        ok: true,
        connected: false,
        message: "اتصال ربات قطع شد"
      });

    } catch (error) {
      console.error("Bale disconnect error:", error.message);

      res.status(400).json({
        ok: false,
        error: error.message
      });
    }
  });

  // دریافت پیام‌های بله
  router.post("/api/bale/webhook/:secret", async (req, res) => {
    console.log("📩 BALE WEBHOOK RECEIVED", {
      updateId: req.body?.update_id,
      hasMessage: !!req.body?.message
    });

    let config;

    try {
      config = getConfig();
    } catch (error) {
      console.error("Bale config error:", error.message);
      return res.sendStatus(503);
    }

    // بررسی رمز اختصاصی Webhook
    if (!safeCompare(req.params.secret, config.webhookSecret)) {
      console.error("❌ Bale webhook secret mismatch");
      return res.sendStatus(404);
    }

    console.log("✅ Bale webhook secret verified");

    try {
      const update = req.body;
      const message = update?.message;

      if (!message?.chat?.id) {
        console.log("Bale update has no message or chat ID");
        return res.json({ ok: true });
      }

      const chatId = message.chat.id;
      const senderId = String(message.from?.id || "");
      console.log("BALE MESSAGE FIELDS:", Object.keys(message || {}));
      console.log("BALE INVOICE FIELDS:", Object.keys(message?.invoice || {}));

console.log("BALE INVOICE SUMMARY:", {
  title: message?.invoice?.title,
  description: message?.invoice?.description,
  currency: message?.invoice?.currency,
  total_amount: message?.invoice?.total_amount,
  hasPayload: !!message?.invoice?.payload
});
      console.log("BALE CHAT TYPE:", message?.chat?.type);
      const incomingText = String(message.text || "").trim();

      console.log("📝 Bale message received:", {
        chatId,
        senderId,
        text: incomingText
      });

      let reply = "";

      // شروع ربات
      if (
        incomingText === "/start" ||
        incomingText.startsWith("/start ")
      ) {
        reply =
          "🧡 به ربات دستیار مدیریت مدرسه خوش آمدید!\n\n" +
          "🤖 همراه هوشمند مدارس\n\n" +
          "🏫 آموزش و راهنمای سامانه\n" +
          "💳 اطلاعات خرید و تمدید اشتراک\n" +
          "⏳ پیگیری اعتبار اشتراک\n" +
          "🧑‍💻 ارتباط با پشتیبانی\n\n" +
          "✨ مدیریت هوشمند مدرسه، ساده‌تر از همیشه!";
      }

      // ورود به پنل مالک
      else if (incomingText === "/owner") {
        if (!config.ownerId) {
          reply = "⚠️ شناسه مالک در تنظیمات سرور ثبت نشده است.";
        } else if (senderId !== config.ownerId) {
          console.log("Unauthorized owner panel attempt:", senderId);

          reply = "⛔ شما اجازه دسترسی به پنل مالک را ندارید.";
        } else if (message.chat.type && message.chat.type !== "private") {
          reply = "لطفاً برای ورود به پنل مالک، در گفتگوی خصوصی ربات اقدام کنید.";
        } else {
          console.log("👑 Owner entered the bot panel");
          reply = ownerMenu();
        }
      }

      // دستورات پنل مالک
      else if (
        [
          "/schools",
          "/users",
          "/payments",
          "/renewals",
          "/broadcast",
          "/settings"
        ].includes(incomingText)
      ) {
        if (senderId !== config.ownerId || !config.ownerId) {
          reply = "⛔ دسترسی غیرمجاز است.";
        } else {
          reply =
            "🚧 این بخش هنوز به دیتابیس متصل نشده است.\n\n" +
            "در مرحله بعد قابلیت واقعی این بخش را فعال می‌کنیم.";
        }
      }

      // سایر پیام‌ها
      else {
        reply =
          "سلام! 🧡\n\n" +
          "برای شروع، دستور /start را ارسال کنید.\n\n" +
          "برای ورود مالک به پنل اختصاصی، دستور /owner را بفرستید.";
      }

      console.log("📨 Preparing Bale reply:", {
        chatId,
        replyLength: reply.length
      });

      await baleRequest(config.token, "sendMessage", {
        chat_id: chatId,
        text: reply
      });

      console.log("✅ Bale reply sent successfully", {
        chatId,
        updateId: update?.update_id
      });

      return res.json({ ok: true });

    } catch (error) {
      console.error("❌ Bale webhook error:", error.message);

      return res.sendStatus(500);
    }
  });

  return router;
}
