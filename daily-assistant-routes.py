
// daily-assistant-routes.js
// APIهای دستیار روزانه مدرسه

import express from "express";

import {
  createDailyTask,
  getDailyTasks,
  completeDailyTask,
  cancelDailyTask,
  recordDailyActivity,
  getDailyActivity,
  createNotification,
  getNotifications,
  markNotificationRead,
  getDailyDashboard,
  getUserPreferences,
  updateUserPreferences,
  getSchoolDailySummary
} from "./daily-assistant.js";

function asyncHandler(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function createActor(req, resolveActor) {
  const actor = resolveActor(req);

  if (!actor?.userId || !actor?.schoolId || !actor?.role) {
    const error = new Error("اطلاعات کاربر احراز هویت‌شده کامل نیست.");
    error.status = 401;
    throw error;
  }

  const role = String(actor.role).toLowerCase();

  if (!["admin", "teacher"].includes(role)) {
    const error = new Error("دسترسی به دستیار روزانه مجاز نیست.");
    error.status = 403;
    throw error;
  }

  return {
    userId: String(actor.userId),
    schoolId: String(actor.schoolId),
    role
  };
}

function sendError(res, error) {
  const status = Number(error.status) || 400;

  return res.status(status).json({
    success: false,
    message: error.message || "خطای نامشخص رخ داد."
  });
}

export function createDailyAssistantRouter({
  pool,
  authMiddleware,
  resolveActor
}) {
  if (!pool) throw new Error("pool الزامی است.");

  if (typeof authMiddleware !== "function") {
    throw new Error("authMiddleware فعلی پروژه باید ارسال شود.");
  }

  if (typeof resolveActor !== "function") {
    throw new Error("تابع resolveActor باید ارسال شود.");
  }

  const router = express.Router();

  router.use(authMiddleware);

  router.use((req, res, next) => {
    try {
      req.dailyActor = createActor(req, resolveActor);
      next();
    } catch (error) {
      sendError(res, error);
    }
  });

  // میزکار روزانه
  router.get("/dashboard", asyncHandler(async (req, res) => {
    const result = await getDailyDashboard(pool, req.dailyActor);

    res.json({
      success: true,
      data: result
    });
  }));

  // وظایف روزانه کاربر
  router.get("/tasks", asyncHandler(async (req, res) => {
    const result = await getDailyTasks(
      pool,
      req.dailyActor,
      { date: req.query.date }
    );

    res.json({
      success: true,
      data: result
    });
  }));

  // ایجاد وظیفه برای خود کاربر
  router.post("/tasks", asyncHandler(async (req, res) => {
    const result = await createDailyTask(
      pool,
      req.dailyActor,
      {
        title: req.body?.title,
        description: req.body?.description,
        dueDate: req.body?.dueDate,
        reminderAt: req.body?.reminderAt,
        userId: req.body?.userId,
        role: req.body?.role
      }
    );

    res.status(201).json({
      success: true,
      message: "وظیفه با موفقیت ایجاد شد.",
      data: result
    });
  }));

  // تکمیل وظیفه
  router.post("/tasks/:id/complete", asyncHandler(async (req, res) => {
    const result = await completeDailyTask(
      pool,
      req.dailyActor,
      req.params.id
    );

    res.json({
      success: true,
      message: "وظیفه تکمیل شد.",
      data: result
    });
  }));

  // لغو وظیفه
  router.post("/tasks/:id/cancel", asyncHandler(async (req, res) => {
    const result = await cancelDailyTask(
      pool,
      req.dailyActor,
      req.params.id
    );

    res.json({
      success: true,
      message: "وظیفه لغو شد.",
      data: result
    });
  }));

  // ثبت فعالیت
  router.post("/activity", asyncHandler(async (req, res) => {
    const result = await recordDailyActivity(
      pool,
      req.dailyActor,
      {
        type: req.body?.type,
        description: req.body?.description,
        referenceId: req.body?.referenceId,
        metadata: req.body?.metadata
      }
    );

    res.status(201).json({
      success: true,
      data: result
    });
  }));

  // مشاهده فعالیت‌های امروز
  router.get("/activity", asyncHandler(async (req, res) => {
    const result = await getDailyActivity(
      pool,
      req.dailyActor,
      { limit: req.query.limit }
    );

    res.json({
      success: true,
      data: result
    });
  }));

  // اعلان‌های کاربر
  router.get("/notifications", asyncHandler(async (req, res) => {
    const result = await getNotifications(
      pool,
      req.dailyActor,
      { limit: req.query.limit }
    );

    res.json({
      success: true,
      data: result
    });
  }));

  // علامت‌گذاری اعلان به‌عنوان خوانده‌شده
  router.post(
    "/notifications/:id/read",
    asyncHandler(async (req, res) => {
      const result = await markNotificationRead(
        pool,
        req.dailyActor,
        req.params.id
      );

      res.json({
        success: true,
        message: "اعلان خوانده شد.",
        data: result
      });
    })
  );

  // تنظیمات اعلان کاربر
  router.get("/preferences", asyncHandler(async (req, res) => {
    const result = await getUserPreferences(pool, req.dailyActor);

    res.json({
      success: true,
      data: result
    });
  }));

  router.patch("/preferences", asyncHandler(async (req, res) => {
    const result = await updateUserPreferences(
      pool,
      req.dailyActor,
      req.body || {}
    );

    res.json({
      success: true,
      message: "تنظیمات ذخیره شد.",
      data: result
    });
  }));

  // گزارش کلی مدرسه؛ فقط مدیر
  router.get("/school-summary", asyncHandler(async (req, res) => {
    if (req.dailyActor.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "این گزارش فقط برای مدیر مدرسه قابل مشاهده است."
      });
    }

    const result = await getSchoolDailySummary(
      pool,
      req.dailyActor
    );

    res.json({
      success: true,
      data: result
    });
  }));

  // مدیریت خطاهای این Router
  router.use((error, req, res, next) => {
    console.error("[Daily Assistant API]", error);

    if (res.headersSent) return next(error);

    return sendError(res, error);
  });

  return router;
}
