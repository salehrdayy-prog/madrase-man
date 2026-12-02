
import express from "express";
import crypto from "crypto";

const router = express.Router();

function safeCompare(a, b) {
  const aBuf = Buffer.from(String(a || ""));
  const bBuf = Buffer.from(String(b || ""));
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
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

function getConfig() {
  const token = process.env.BALE_BOT_TOKEN;
  const webhookSecret = process.env.BALE_WEBHOOK_SECRET;
  const baseUrl = (
    process.env.BALE_WEBHOOK_BASE_URL ||
    "https://madrase-man.onrender.com"
  ).replace(/\/+$/, "");

  if (!token || !webhookSecret) {
    throw new Error("تنظیمات ربات بله در Render کامل نیست");
  }

  if (webhookSecret.length < 32) {
    throw new Error("BALE_WEBHOOK_SECRET باید حداقل ۳۲ کاراکتر باشد");
  }

  if (!baseUrl.startsWith("https://")) {
    throw new Error("آدرس Webhook باید HTTPS باشد");
  }

  return {
    token,
    webhookSecret,
    baseUrl,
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

// وضعیت اتصال ربات
export function createBaleRouter({ ownerSecret }) {

  router.post("/api/owner/bale/status", async (req, res) => {
    if (!verifyOwner(req, res, ownerSecret)) return;

    try {
      const config = getConfig();

      const [bot, webhook] = await Promise.all([
        baleRequest(config.token, "getMe"),
        baleRequest(config.token, "getWebhookInfo")
      ]);

      const connected = webhook?.url === config.webhookUrl;

      res.json({
        ok: true,
        connected,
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

  // اتصال ربات
  router.post("/api/owner/bale/connect", async (req, res) => {
    if (!verifyOwner(req, res, ownerSecret)) return;

    try {
      const config = getConfig();

      // ابتدا اعتبار توکن بررسی می‌شود
      const bot = await baleRequest(config.token, "getMe");

      // سپس Webhook ثبت می‌شود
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
        message: "ربات با موفقیت به سامانه متصل شد"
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

  // دریافت پیام‌های ورودی بله
  router.post("/api/bale/webhook/:secret", async (req, res) => {
    let config;

    try {
      config = getConfig();
    } catch {
      return res.sendStatus(503);
    }

    // مسیر Webhook خودش یک رمز طولانی و محرمانه دارد
    if (!safeCompare(req.params.secret, config.webhookSecret)) {
      return res.sendStatus(404);
    }

    try {
      const update = req.body;
      const message = update?.message;

      if (!message?.chat?.id) {
        return res.json({ ok: true });
      }

      const text = String(message.text || "").trim();

      let reply = "";

      if (text === "/start" || text.startsWith("/start ")) {
        reply =
          "🧡 به ربات دستیار مدیریت مدرسه خوش آمدید!\n\n" +
          "🤖 همراه هوشمند شما برای مدیریت آسان‌تر امور مدرسه\n\n" +
          "🏫 آموزش و راهنمای سامانه\n" +
          "💳 اطلاعات خرید و تمدید اشتراک\n" +
          "⏳ پیگیری اعتبار اشتراک\n" +
          "🧑‍💻 ارتباط با پشتیبانی\n\n" +
          "✨ مدیریت هوشمند مدرسه، ساده‌تر از همیشه!";
      } else {
        reply =
          "سلام! 🧡\n" +
          "برای شروع استفاده از دستیار مدیریت مدرسه، دستور /start را ارسال کنید.";
      }

      await baleRequest(config.token, "sendMessage", {
        chat_id: message.chat.id,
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
