"""سرویس‌های ارتباط با بله، API مدرسه، احراز هویت و زمان‌بندی اعلان‌ها."""
from __future__ import annotations
import asyncio, hashlib, logging, time
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo
import aiohttp, jwt
from config import settings
from database import db

log = logging.getLogger(__name__)

class BaleClient:
    def __init__(self): self.session: aiohttp.ClientSession | None = None
    async def start(self):
        timeout = aiohttp.ClientTimeout(total=settings.request_timeout)
        self.session = aiohttp.ClientSession(timeout=timeout)
    async def close(self):
        if self.session: await self.session.close()
    async def call(self, method: str, payload: dict | None = None):
        if not self.session: raise RuntimeError("Bale client not started")
        url = f"https://tapi.bale.ai/bot{settings.bale_bot_token}/{method}"
        async with self.session.post(url, json=payload or {}) as response:
            data = await response.json(content_type=None)
            if response.status >= 400 or not data.get("ok"):
                raise RuntimeError(data.get("description") or f"Bale API error {response.status}")
            return data.get("result")
    async def send(self, chat_id: str | int, text: str, reply_markup: dict | None = None):
        body = {"chat_id": str(chat_id), "text": str(text)}
        if reply_markup: body["reply_markup"] = reply_markup
        return await self.call("sendMessage", body)
    async def answer_callback(self, callback_id: str, text: str = ""):
        return await self.call("answerCallbackQuery", {"callback_query_id": callback_id, "text": text})
    async def get_updates(self, offset: int | None = None):
        body = {"timeout": settings.poll_timeout, "allowed_updates": ["message", "callback_query"]}
        if offset is not None: body["offset"] = offset
        return await self.call("getUpdates", body)

bale = BaleClient()

class SchoolAPI:
    def __init__(self): self.session: aiohttp.ClientSession | None = None
    async def start(self):
        if not bale.session:
            timeout = aiohttp.ClientTimeout(total=settings.request_timeout)
            self.session = aiohttp.ClientSession(timeout=timeout)
        else: self.session = bale.session
    async def request_full(self, method: str, api_path: str, actor: dict, params=None, body=None):
        token = actor.get("token")
        if not token: raise RuntimeError("توکن دسترسی حساب دریافت نشد؛ اتصال حساب را دوباره بررسی کنید.")
        url = settings.api_base_url + api_path
        async with self.session.request(method, url, params=params, json=body,
                headers={"Authorization": f"Bearer {token}"}) as response:
            data = await response.json(content_type=None)
            if response.status >= 400 or data.get("success") is False or data.get("ok") is False:
                raise RuntimeError(data.get("message") or data.get("error") or f"خطای API مدرسه ({response.status})")
            return data.get("data", data)

    async def request(self, method: str, path: str, actor: dict, params=None, body=None):
        return await self.request_full(method, "/api/daily-assistant" + path, actor, params=params, body=body)

    def token_for(self, actor: dict) -> str:
        now = datetime.now(timezone.utc)
        payload = {"id": str(actor["user_id"]), "role": actor["role"],
                   "schoolId": str(actor["school_id"]), "iat": int(now.timestamp()),
                   "exp": int((now + timedelta(days=2)).timestamp())}
        return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")

    async def actor_for(self, bale_user_id: str, role: str | None = None) -> dict | None:
        actor = await db.get_actor(bale_user_id, role)
        if not actor: return None
        actor["token"] = self.token_for(actor)
        return actor

    async def link_code(self, actor: dict) -> str:
        token = actor.get("token") or self.token_for(actor)
        url = settings.api_base_url + "/api/daily-assistant/bale-link-code"
        async with self.session.post(url, headers={"Authorization": f"Bearer {token}"}) as response:
            data = await response.json(content_type=None)
            if response.status >= 400 or not data.get("success"):
                raise RuntimeError(data.get("message", "ساخت کد اتصال ناموفق بود."))
            return str(data["code"])

school_api = SchoolAPI()

async def consume_link_code(code: str, bale_user_id: str, chat_id: str) -> tuple[bool, str]:
    normalized = str(code).translate(str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")).strip()
    if len(normalized) != 6 or not normalized.isdigit(): return False, ""
    digest = hashlib.sha256(normalized.encode()).hexdigest()
    pool = db.require_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow("""SELECT code_hash,school_id,user_id,role,expires_at,consumed_at
                FROM bale_account_link_codes WHERE code_hash=$1 FOR UPDATE""", digest)
            if not row: return False, ""
            if row["consumed_at"] or row["expires_at"] <= datetime.now(timezone.utc):
                return True, "⏰ کد اتصال منقضی شده یا قبلاً استفاده شده است. از داخل سایت کد تازه بگیرید."
            if row["role"] == "admin":
                valid = await conn.fetchval("SELECT id FROM admins WHERE id=$1", int(row["user_id"]))
            else:
                valid = await conn.fetchval("SELECT id FROM teachers WHERE id=$1 AND admin_id=$2", int(row["user_id"]), row["school_id"])
            if not valid:
                await conn.execute("UPDATE bale_account_link_codes SET consumed_at=NOW() WHERE code_hash=$1", digest)
                return True, "❌ حساب مدرسه پیدا نشد. از سایت کد اتصال تازه بگیرید."
            await conn.execute("UPDATE bale_account_link_codes SET consumed_at=NOW() WHERE code_hash=$1", digest)
            await conn.execute("""INSERT INTO bale_account_links(school_id,user_id,role,bale_user_id,bale_chat_id)
                VALUES($1,$2,$3,$4,$5) ON CONFLICT(school_id,user_id,role) DO UPDATE SET
                bale_user_id=EXCLUDED.bale_user_id,bale_chat_id=EXCLUDED.bale_chat_id,updated_at=NOW()""",
                row["school_id"], str(row["user_id"]), row["role"], str(bale_user_id), str(chat_id))
            await conn.execute("""INSERT INTO bale_user_preferences(school_id,user_id,role)
                VALUES($1,$2,$3) ON CONFLICT(school_id,user_id,role) DO NOTHING""",
                row["school_id"], str(row["user_id"]), row["role"])
    return True, f"✅ حساب {'مدیر' if row['role']=='admin' else 'معلم'} با موفقیت متصل شد."

async def _build_digest(user: dict, digest_type: str, local_date: str) -> str:
    school_id, user_id, role = user["school_id"], user["user_id"], user["role"]
    tasks = await db.fetch("""SELECT title,status,due_date FROM bale_daily_tasks
        WHERE school_id=$1 AND user_id=$2 AND role=$3 AND due_date=$4 AND status<>'cancelled'
        ORDER BY status,created_at""", school_id, user_id, role, local_date)
    events = await db.fetch("""SELECT title,starts_at,description FROM bale_school_calendar
        WHERE school_id=$1 AND starts_at::date=$2::date AND visibility IN ('school','staff')
        ORDER BY starts_at LIMIT 10""", school_id, local_date)
    lines = []
    labels = {"morning":"🌅 خلاصه صبح مدرسه", "reminder":"⏰ یادآوری میان‌روز", "evening":"🌙 خلاصه پایان روز"}
    lines.append(labels[digest_type] + f"\n📅 {local_date}")
    pending = [x for x in tasks if x["status"] == "pending"]
    done = [x for x in tasks if x["status"] == "completed"]
    lines.append(f"\n📌 وظایف: {len(pending)} در انتظار، {len(done)} تکمیل‌شده")
    for item in pending[:8]: lines.append(f"• {item['title']}")
    if events:
        lines.append("\n🗓 رویدادهای امروز:")
        for event in events: lines.append(f"• {event['title']}")
    if role == "teacher":
        rows = await db.fetch("""SELECT c.name,COUNT(s.id)::int AS students_count,
            (SELECT COUNT(*)::int FROM attendance a WHERE a.class_id=c.id AND a.date=$2) AS attendance_count
            FROM classes c LEFT JOIN students s ON s.class_id=c.id WHERE c.teacher_id=$1 GROUP BY c.id,c.name ORDER BY c.name""", int(user_id), local_date)
        missing = [r for r in rows if r["attendance_count"] < r["students_count"]]
        if missing:
            lines.append("\n📝 کلاس‌های نیازمند ثبت حضور و غیاب:")
            for row in missing: lines.append(f"• {row['name']} ({row['attendance_count']}/{row['students_count']})")
    return "\n".join(lines)

async def _send_due_notifications() -> None:
    pool = db.require_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            claimed = await conn.fetch("""WITH due AS (
                SELECT n.id FROM bale_notifications n JOIN bale_account_links l
                  ON l.school_id=n.school_id AND l.user_id=n.user_id AND l.role=n.role
                WHERE n.status='pending' AND (n.scheduled_at IS NULL OR n.scheduled_at<=NOW())
                ORDER BY COALESCE(n.scheduled_at,NOW()) ASC FOR UPDATE OF n SKIP LOCKED LIMIT 40
            ) UPDATE bale_notifications n SET status='failed',processing_at=NOW(),attempt_count=attempt_count+1
              FROM due WHERE n.id=due.id RETURNING n.*""")
    for item in claimed:
        link = await db.fetchrow("SELECT bale_chat_id FROM bale_account_links WHERE school_id=$1 AND user_id=$2 AND role=$3", item['school_id'], item['user_id'], item['role'])
        try:
            if not link: raise RuntimeError("شناسه گفت‌وگوی بله پیدا نشد")
            await bale.send(link['bale_chat_id'], f"🔔 {item['title']}\n\n{item['message']}")
            await db.execute("UPDATE bale_notifications SET status='sent',sent_at=NOW(),processing_at=NULL WHERE id=$1", item['id'])
        except Exception:
            log.exception("ارسال اعلان %s ناموفق بود", item['id'])
            if int(item['attempt_count'] or 0) >= 5:
                await db.execute("UPDATE bale_notifications SET status='failed',processing_at=NULL WHERE id=$1", item['id'])
            else:
                await db.execute("UPDATE bale_notifications SET status='pending',processing_at=NULL,scheduled_at=NOW()+INTERVAL '2 minutes' WHERE id=$1", item['id'])

async def _send_daily_digests() -> None:
    users = await db.fetch("""SELECT p.school_id::text AS school_id,p.user_id,p.role,p.morning_enabled,
        p.reminder_enabled,p.evening_enabled,p.morning_time,p.reminder_time,p.evening_time,p.timezone
        FROM bale_user_preferences p WHERE EXISTS (SELECT 1 FROM bale_account_links l
        WHERE l.school_id=p.school_id AND l.user_id=p.user_id AND l.role=p.role)""")
    now_utc = datetime.now(timezone.utc)
    for user in users:
        try: local_now = now_utc.astimezone(ZoneInfo(user['timezone'] or settings.timezone))
        except Exception: local_now = now_utc.astimezone(ZoneInfo(settings.timezone))
        local_date, local_time = local_now.date(), local_now.strftime('%H:%M')
        for kind, enabled_key, time_key in (("morning","morning_enabled","morning_time"),("reminder","reminder_enabled","reminder_time"),("evening","evening_enabled","evening_time")):
            if not user[enabled_key] or str(user[time_key])[:5] != local_time: continue
            inserted = await db.fetchrow("""INSERT INTO bale_daily_digest_log(school_id,user_id,role,digest_date,digest_type)
                VALUES($1,$2,$3,$4,$5) ON CONFLICT(school_id,user_id,role,digest_date,digest_type) DO NOTHING RETURNING id""",
                user['school_id'],user['user_id'],user['role'],local_date,kind)
            if not inserted: continue
            link = await db.fetchrow("SELECT bale_chat_id FROM bale_account_links WHERE school_id=$1 AND user_id=$2 AND role=$3",user['school_id'],user['user_id'],user['role'])
            try:
                if not link: raise RuntimeError('شناسه گفت‌وگوی بله پیدا نشد')
                message = await _build_digest(user,kind,local_date.isoformat())
                if message: await bale.send(link['bale_chat_id'],message)
            except Exception:
                log.exception('ارسال خلاصه %s برای %s ناموفق بود',kind,user['user_id'])
                await db.execute("DELETE FROM bale_daily_digest_log WHERE id=$1",inserted['id'])

async def _run_reminder_maintenance() -> None:
    """ساخت یادآورهای حضور و غیاب و رویداد طبق قواعد زمان‌بند نسخه JS."""
    await db.execute("""WITH local_day AS (
        SELECT s.school_id,s.teacher_id,s.class_id,s.reminder_time,s.weekdays,
          (NOW() AT TIME ZONE COALESCE(p.timezone,'Asia/Tehran'))::date AS today,
          EXTRACT(DOW FROM NOW() AT TIME ZONE COALESCE(p.timezone,'Asia/Tehran'))::int AS dow,
          (NOW() AT TIME ZONE COALESCE(p.timezone,'Asia/Tehran'))::time AS local_time
        FROM bale_attendance_reminder_settings s
        LEFT JOIN bale_user_preferences p ON p.school_id=s.school_id AND p.user_id=s.teacher_id::text AND p.role='teacher'
        WHERE s.enabled=TRUE
      ), eligible AS (
        SELECT d.school_id,d.teacher_id,d.class_id,d.today,c.name AS class_name
        FROM local_day d JOIN classes c ON c.id=d.class_id
        WHERE d.dow::smallint=ANY(d.weekdays) AND d.local_time>=d.reminder_time
          AND (SELECT COUNT(*) FROM attendance a WHERE a.class_id=d.class_id AND a.date=d.today::text)
              < (SELECT COUNT(*) FROM students st WHERE st.class_id=d.class_id)
          AND EXISTS (SELECT 1 FROM bale_account_links l WHERE l.school_id=d.school_id AND l.user_id=d.teacher_id::text AND l.role='teacher')
      ), inserted AS (
        INSERT INTO bale_attendance_reminder_log(school_id,teacher_id,class_id,reminder_date)
        SELECT school_id,teacher_id,class_id,today FROM eligible ON CONFLICT DO NOTHING
        RETURNING school_id,teacher_id,class_id,reminder_date
      )
      INSERT INTO bale_notifications(school_id,user_id,role,title,message,notification_type,scheduled_at,reference_id,status)
      SELECT i.school_id,i.teacher_id::text,'teacher','یادآوری ثبت حضور و غیاب',
        'برای کلاس «'||c.name||'» هنوز حضور و غیاب امروز ثبت نشده است.',
        'attendance_reminder',NOW(),'class:'||i.class_id||':'||i.reminder_date,'pending'
      FROM inserted i JOIN classes c ON c.id=i.class_id ON CONFLICT DO NOTHING""")

    await db.execute("""WITH due AS (
        SELECT id,school_id,title,description,visibility,class_id FROM bale_school_calendar
        WHERE reminder_at IS NOT NULL AND reminder_at<=NOW() AND reminder_queued_at IS NULL
        ORDER BY reminder_at FOR UPDATE SKIP LOCKED LIMIT 50
      ), recipients AS (
        SELECT d.id AS event_id,d.school_id,d.title,d.description,l.user_id,l.role
        FROM due d JOIN bale_account_links l ON l.school_id=d.school_id
        WHERE d.visibility IN ('school','staff') OR (d.visibility='class' AND l.role='admin')
          OR (d.visibility='class' AND l.role='teacher' AND l.user_id IN
            (SELECT c.teacher_id::text FROM classes c WHERE c.id=d.class_id))
      ), logged AS (
        INSERT INTO bale_calendar_reminder_log(event_id,user_id,role)
        SELECT event_id,user_id,role FROM recipients ON CONFLICT(event_id,user_id,role) DO NOTHING
        RETURNING event_id,user_id,role
      ), notified AS (
        INSERT INTO bale_notifications(school_id,user_id,role,title,message,notification_type,scheduled_at,reference_id,status)
        SELECT r.school_id,r.user_id,r.role,'یادآوری رویداد مدرسه',
          r.title||CASE WHEN COALESCE(r.description,'')='' THEN '' ELSE E'\n'||r.description END,
          'calendar_reminder',NOW(),'calendar:'||r.event_id,'pending'
        FROM recipients r JOIN logged l ON l.event_id=r.event_id AND l.user_id=r.user_id AND l.role=r.role
        RETURNING id
      ), updated AS (
        UPDATE bale_school_calendar e SET reminder_queued_at=NOW() FROM due d WHERE e.id=d.id RETURNING e.id
      ) SELECT COUNT(*) FROM notified""")

async def notification_worker(stop: asyncio.Event):
    """ارسال اعلان‌های موعددار و خلاصه‌های صبح/میان‌روز/پایان روز با قفل امن ردیفی."""
    while not stop.is_set():
        try:
            await _run_reminder_maintenance()
            await _send_due_notifications()
            await _send_daily_digests()
        except Exception:
            log.exception("notification worker error")
        try: await asyncio.wait_for(stop.wait(), timeout=20)
        except asyncio.TimeoutError: pass
