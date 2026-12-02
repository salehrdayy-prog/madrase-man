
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

  if (!token || !webhookSecret || !ownerId) {
    throw new Error("تنظیمات ربات بله در Render کامل نیست");
  }

  if (webhookSecret.length < 32) {
    throw new Error("کلید Webhook باید حداقل ۳۲ کاراکتر باشد");
  }

  if (!/^\d+$/.test(ownerId)) {
    throw new Error("شناسه مالک باید عددی باشد");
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
      data?.description || `خطا در ارتباط با بله (${response.status})`
    );
  }

  return data.result;
}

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
    "برای خروج از پنل /start را ارسال کنید."
  );
}

export function createBaleRouter({ ownerSecret }) {
  const router = express.Router();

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
      res.status(400).json({
        ok: false,
        connected: false,
        error: error.message
      });
    }
  });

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

  router.post("/api/owner/bale/disconnect", async (req, res) => {
    if (!verifyOwner(req, res, ownerSecret)) return;

    try {
      const { token } = getConfig();
      await baleRequest(token, "deleteWebhook");

      res.json({
        ok: true,
        connected: false,
        message: "Webhook ربات غیرفعال شد"
      });
    } catch (error) {
      res.status(400).json({
        ok: false,
        error: error.message
      });
    }
  });

  router.post("/api/bale/webhook/:secret", async (req, res) => {
    console.log("📩 BALE WEBHOOK RECEIVED", {
  updateId: req.body?.update_id,
  hasMessage: !!req.body?.message,
  chatId: req.body?.message?.chat?.id
});
    let config;

    try {
      config = getConfig();
    } catch {
      return res.sendStatus(503);
    }

    if (!safeCompare(req.params.secret, config.webhookSecret)) {
      return res.sendStatus(404);
    }

    try {
      const message = req.body?.message;

      if (!message?.chat?.id) {
        return res.json({ ok: true });
      }

      const chatId = message.chat.id;
      const senderId = String(message.from?.id || "");
      const incomingText = String(message.text || "").trim();

      let reply;

      if (incomingText === "/start" || incomingText.startsWith("/start ")) {
        reply =
          "🧡 به ربات دستیار مدیریت مدرسه خوش آمدید!\n\n" +
          "🤖 همراه هوشمند مدارس\n\n" +
          "برای مشاهده امکانات، از دستورات ربات استفاده کنید.";
      } else if (incomingText === "/owner") {
        if (senderId !== config.ownerId) {
          reply = "⛔ شما اجازه دسترسی به پنل مالک را ندارید.";
        } else {
          reply = ownerMenu();
        }
      } else if (
        ["/schools", "/users", "/payments", "/renewals",
         "/broadcast", "/settings"].includes(incomingText)
      ) {
        if (senderId !== config.ownerId) {
          reply = "⛔ دسترسی غیرمجاز است.";
        } else {
          reply =
            "این بخش هنوز به دیتابیس متصل نشده است.\n" +
            "در مرحله بعد آن را فعال می‌کنیم.";
        }
      } else {
        reply =
          "سلام! 🧡\n\n" +
          "برای شروع دستور /start را ارسال کنید.\n" +
          "برای ورود مالک، دستور /owner مخصوص حساب مالک است.";
      }

      await baleRequest(config.token, "sendMessage", {
        chat_id: chatId,
        text: reply
      });

      return res.json({ ok: true });
    } catch (error) {
      console.error("Bale webhook error:", error.message);
      return res.sendStatus(500);
    }
  });

  return router;
}
