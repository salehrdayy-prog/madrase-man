"""تمام پردازش پیام‌ها و منوهای ربات؛ پنل مالک و چالش روزانه عمداً وجود ندارند."""
from __future__ import annotations
import logging, re
from datetime import date, datetime
from zoneinfo import ZoneInfo
from typing import Any
from database import db
from services import bale, school_api, consume_link_code
from config import settings

log = logging.getLogger(__name__)

def school_today():
    try:
        return datetime.now(ZoneInfo(settings.timezone)).date()
    except Exception:
        return date.today()

B = {
 "BUY":"🛒 خرید اشتراک", "RENEW":"🔄 تمدید اشتراک", "HELP":"📌 راهنمای خرید",
 "CANCEL":"❌ لغو عملیات", "CONNECT_ADMIN":"🔗 اتصال حساب مدیر", "CONNECT_TEACHER":"👨‍🏫 اتصال حساب معلم",
 "BACK_DAILY":"↩️ بازگشت به دستیار روزانه",
 "FEEDBACK":"📨 ثبت گزارش، مشکل یا پیشنهاد", "SUGGEST":"💡 یه قابلیت هم تو پیشنهاد بده",
 "WORKSPACE":"🗂 میز کار", "TASKS":"📌 وظایف", "CALENDAR":"🗓 تقویم مدرسه",
 "SCHEDULE":"📚 برنامه کلاسی", "REPORTS":"📊 گزارش‌ها", "SETTINGS":"⚙️ تنظیمات و یادآوری‌ها",
 "ANNOUNCEMENTS":"📣 اعلام‌ها", "ACTIVITY":"📝 فعالیت‌های ثبت‌شده", "TEACHERS":"👨‍🏫 مدیریت معلمان",
 "TEACHER_ADD":"➕ افزودن معلم", "TEACHER_LIST":"📋 فهرست معلمان", "BACK":"🔙 بازگشت",
 "ADD_TASK":"➕ ثبت وظیفه", "ADD_EVENT":"➕ ثبت رویداد", "SEND_ANN":"📢 ارسال اعلام مدرسه",
 "MORNING":"🌅 تغییر خلاصه صبح", "REMINDER":"⏰ تغییر یادآوری‌ها", "EVENING":"🌙 تغییر خلاصه پایان روز",
 "ATTENDANCE":"📝 تغییر یادآور حضور و غیاب", "LINK":"🔗 اتصال بله", "HELP_DAILY":"❔ راهنمای میزکار",
 "ROLE_ADMIN":"👑 ورود با نقش مدیر", "ROLE_TEACHER":"👨‍🏫 ورود با نقش معلم",
 "FEEDBACK_BUG":"🐞 گزارش خطا", "FEEDBACK_PROBLEM":"⚠️ گزارش مشکل", "FEEDBACK_SUGGESTION":"💡 پیشنهاد قابلیت", "FEEDBACK_OTHER":"📝 سایر موارد"
}


def keyboard(rows: list[list[str]], persistent: bool = True) -> dict:
    return {"keyboard": [[{"text": t} for t in row] for row in rows], "resize_keyboard": True, "is_persistent": persistent}

MAIN = keyboard([[B['BUY'], B['RENEW']], [B['CONNECT_ADMIN']], [B['CONNECT_TEACHER']], [B['WORKSPACE']], [B['HELP']], [B['FEEDBACK'], B['SUGGEST']]])
ROLE = keyboard([[B['ROLE_ADMIN']], [B['ROLE_TEACHER']], [B['BACK']]])
DAILY = keyboard([[B['WORKSPACE'], B['TASKS']], [B['CALENDAR'], B['SCHEDULE']], [B['REPORTS'], B['ANNOUNCEMENTS']], [B['SETTINGS'], B['LINK']], [B['HELP_DAILY']], [B['BACK']]])
TASK_MENU = keyboard([[B['ADD_TASK']], [B['BACK_DAILY']]])
CAL_MENU = keyboard([[B['ADD_EVENT']], [B['BACK_DAILY']]])
CAL_READ_MENU = keyboard([[B['BACK_DAILY']]])
SETTINGS_MENU = keyboard([[B['MORNING'], B['REMINDER']], [B['EVENING'], B['ATTENDANCE']], [B['BACK_DAILY']]])
ADMIN_SETTINGS_MENU = keyboard([[B['MORNING'], B['REMINDER']], [B['EVENING']], [B['BACK_DAILY']]])
ANNOUNCEMENTS_MENU = keyboard([[B['SEND_ANN']], [B['BACK_DAILY']]])
ANNOUNCEMENTS_READ_MENU = keyboard([[B['BACK_DAILY']]])
LINK_MENU = keyboard([[B['CONNECT_ADMIN']], [B['CONNECT_TEACHER']], [B['BACK_DAILY']]])
FEEDBACK_MENU = keyboard([[B['FEEDBACK_BUG'], B['FEEDBACK_PROBLEM']], [B['FEEDBACK_SUGGESTION'], B['FEEDBACK_OTHER']], [B['BACK']]])
TEACHER_MENU = keyboard([[B['TEACHER_ADD'], B['TEACHER_LIST']], [B['BACK_DAILY']]])
CANCEL_MENU = keyboard([[B['CANCEL']]])


def _fmt(value: Any) -> str:
    if value is None: return "—"
    if isinstance(value, dict): return "\n".join(f"{k}: {_fmt(v)}" for k,v in value.items())
    if isinstance(value, list): return "\n".join(f"• {_fmt(x)}" for x in value) or "موردی ثبت نشده است."
    return str(value)

async def main_keyboard_for(user_id: str) -> dict:
    """پس از خرید موفق یا اتصال حساب مدیر، گزینه خرید اولیه دوباره نمایش داده نشود."""
    try:
        linked_admin = await db.fetchrow(
            "SELECT id FROM bale_account_links WHERE bale_user_id=$1 AND role='admin' LIMIT 1",
            str(user_id)
        )
        purchased = await db.fetchrow(
            "SELECT id FROM bale_payment_requests WHERE bale_user_id=$1 AND request_type='buy' AND status='approved' LIMIT 1",
            str(user_id)
        )
        rows = [[B['RENEW']]] if linked_admin or purchased else [[B['BUY'], B['RENEW']]]
        rows += [[B['CONNECT_ADMIN']], [B['CONNECT_TEACHER']], [B['WORKSPACE']], [B['HELP']], [B['FEEDBACK'], B['SUGGEST']]]
        return keyboard(rows)
    except Exception:
        log.exception("Could not build personalized main keyboard")
        return MAIN

async def send(chat_id: str, text: str, markup: dict | None = None):
    if markup is MAIN:
        markup = await main_keyboard_for(chat_id)
    await bale.send(chat_id, text, markup)

async def actor_for(uid: str, role: str | None = None):
    accounts = await db.linked_accounts(uid)
    if not accounts: return None, []
    if role:
        selected = next((a for a in accounts if a['role'] == role), None)
        if selected: selected['token'] = school_api.token_for(selected)
        return selected, accounts
    if len(accounts) == 1:
        accounts[0]['token'] = school_api.token_for(accounts[0])
        return accounts[0], accounts
    return None, accounts

async def daily_call(uid: str, role: str | None, method: str, path: str, *, params=None, body=None):
    if role is None:
        role = await db.get_active_role(uid)
    actor, accounts = await actor_for(uid, role)
    if not actor:
        if len(accounts) > 1:
            await send(uid, "برای ادامه، نقش موردنظر را انتخاب کنید:", ROLE)
        else:
            await send(uid, "ابتدا حساب مدیر یا معلم را از بخش اتصال حساب به ربات متصل کنید.", MAIN)
        return None
    try:
        return await school_api.request(method, path, actor, params=params, body=body)
    except Exception as exc:
        log.exception("Daily API request failed: %s %s", method, path)
        message = str(exc).strip() or "خطای نامشخص در ارتباط با سامانه"
        await send(uid, "⚠️ انجام این عملیات با خطا روبه‌رو شد:\n" + message[:500], DAILY)
        return None

async def show_daily_menu(chat: str):
    await send(chat, "🗂 دستیار روزانه مدرسه\nیکی از بخش‌های زیر را انتخاب کنید:", DAILY)

async def show_workspace(chat: str, role: str | None):
    data = await daily_call(chat, role, "GET", "/workspace")
    if data is not None:
        summary = await daily_call(chat, role, "GET", "/smart-summary")
        await send(chat, "🗂 میزکار روزانه\n\n" + _fmt(data) + ("\n\n🧠 خلاصه هوشمند\n" + _fmt(summary) if summary is not None else ""), DAILY)

async def show_tasks(chat: str, role: str | None):
    data = await daily_call(chat, role, "GET", "/tasks", params={"date": school_today().isoformat()})
    if data is None: return
    rows = data if isinstance(data, list) else data.get("items", []) if isinstance(data, dict) else []
    if not rows:
        text = "📌 برای امروز وظیفه‌ای ثبت نشده است."
    else:
        lines = ["📌 وظایف امروز"]
        for item in rows:
            task_id = item.get("id")
            status = item.get("status", "pending")
            lines.append(f"\n#{task_id} | {item.get('title','وظیفه')}\nوضعیت: {status} | سررسید: {item.get('due_date','—')}")
            if task_id and status == "pending":
                lines.append(f"تکمیل: /complete_task {task_id} | لغو: /cancel_task {task_id}")
        text = "\n".join(lines)
    await send(chat, text, TASK_MENU)

async def show_calendar(chat: str, role: str | None):
    data = await daily_call(chat, role, "GET", "/calendar")
    if data is None: return
    rows = data if isinstance(data, list) else data.get("items", []) if isinstance(data, dict) else []
    if rows:
        lines = ["🗓 مناسبت‌های امروز و آینده"]
        for item in rows:
            when = str(item.get("starts_at") or item.get("start_date") or item.get("date") or "")[:10]
            lines.append(f"• {when or 'بدون تاریخ'} — {item.get('title','مناسبت مدرسه')}")
        text = "\n".join(lines)
    else:
        text = "🗓 از امروز به بعد مناسبتی برای مدرسه ثبت نشده است."
    actor, _ = await actor_for(chat, role or await db.get_active_role(chat))
    await send(chat, text, CAL_MENU if actor and actor.get('role') == 'admin' else CAL_READ_MENU)

async def show_schedule(chat: str, role: str | None):
    data = await daily_call(chat, role, "GET", "/schedule")
    if data is None: return
    rows = data if isinstance(data, list) else data.get("items", []) if isinstance(data, dict) else []
    weekdays = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"]
    if not rows:
        text = "📚 هنوز برنامه کلاسی ثبت نشده است."
    else:
        lines = ["📚 برنامه کلاسی مدرسه"]
        for item in rows:
            try: day = int(item.get("weekday", 0))
            except (TypeError, ValueError): day = -1
            day_name = weekdays[day] if 0 <= day < 7 else "روز نامشخص"
            period = f"{str(item.get('starts_at',''))[:5]} تا {str(item.get('ends_at',''))[:5]}"
            lines.append(f"\n• {day_name} | {item.get('class_name','کلاس')} | {item.get('title') or item.get('subject','درس')}\n  {period} | دبیر: {item.get('teacher_name','—')}")
    await send(chat, "\n".join(lines), DAILY)

async def show_reports(chat: str, role: str | None):
    data = await daily_call(chat, role, "GET", "/reports", params={"period":"monthly"})
    if data is not None:
        extra = ""
        actor, _ = await actor_for(chat, role or await db.get_active_role(chat))
        if actor and actor['role'] == 'admin':
            try:
                performance = await school_api.request('GET','/teacher-performance',actor,params={"period":"monthly"})
                extra = "\n\n👨‍🏫 عملکرد معلمان\n" + _fmt(performance)
            except Exception as exc:
                log.exception("Teacher performance report failed")
                extra = "\n\n👨‍🏫 گزارش عملکرد معلمان فعلاً دریافت نشد: " + str(exc)[:250]
        await send(chat, "📊 گزارش ماهانه\nفرمان‌ها: /report_day ، /report_week ، /report_month ، /report_year\n\n" + _fmt(data) + extra, DAILY)

async def show_announcements(chat: str, role: str | None):
    data = await daily_call(chat, role, "GET", "/notifications", params={"limit":20})
    if data is not None:
        actor, _ = await actor_for(chat, role or await db.get_active_role(chat))
        rows = data if isinstance(data, list) else data.get("items", []) if isinstance(data, dict) else []
        lines = ["📣 اعلان‌های مدرسه"]
        for item in rows:
            lines.append(f"\n#{item.get('id')} | {item.get('title','اعلان')}\n{item.get('message','')}")
            if item.get('id') and not item.get('read_at'):
                lines.append(f"خوانده‌شدن: /read_notification {item['id']}")
        if not rows: lines.append("\nاعلان جدیدی وجود ندارد.")
        await send(chat, "\n".join(lines), ANNOUNCEMENTS_MENU if actor and actor.get('role') == 'admin' else ANNOUNCEMENTS_READ_MENU)

async def show_activity(chat: str, role: str | None):
    data = await daily_call(chat, role, "GET", "/activity", params={"limit":20})
    if data is not None: await send(chat, "📝 فعالیت‌های ثبت‌شده\n\n" + _fmt(data), DAILY)

async def show_settings(chat: str, role: str | None):
    data = await daily_call(chat, role, "GET", "/preferences")
    if data is not None:
        actor, _ = await actor_for(chat, role or await db.get_active_role(chat))
        await send(chat, "⚙️ تنظیمات فعلی یادآوری‌ها\n\n" + _fmt(data), SETTINGS_MENU if actor and actor.get('role') == 'teacher' else ADMIN_SETTINGS_MENU)

async def process_state(message: dict, state: str, data: dict) -> bool:
    uid, chat = str(message['from']['id']), str(message['chat']['id'])
    text = (message.get('text') or '').strip()
    if state == 'link_code':
        handled, response = await consume_link_code(text, uid, chat)
        if handled:
            await db.clear_state(uid); await send(chat, response, MAIN); return True
        await send(chat, "کد اتصال باید یک کد ۶ رقمی معتبر باشد. دوباره ارسال کنید یا لغو را بزنید.", CANCEL_MENU); return True
    if state == 'buy_school_name':
        if not 2 <= len(text) <= 255:
            await send(chat, "نام مدرسه باید بین ۲ تا ۲۵۵ نویسه باشد. دوباره وارد کنید:", CANCEL_MENU); return True
        await db.set_state(uid, 'buy_username', {'schoolName':text})
        await send(chat, "👤 نام کاربری مدیر مدرسه را وارد کنید:", CANCEL_MENU); return True
    if state == 'buy_username':
        username = text.removeprefix('@')
        if not re.fullmatch(r'[\w.\-]{3,50}', username, re.UNICODE):
            await send(chat, "نام کاربری باید ۳ تا ۵۰ کاراکتر باشد. دوباره وارد کنید:", CANCEL_MENU); return True
        existing = await db.fetchrow("SELECT id FROM admins WHERE username=$1", username)
        pending = await db.fetchrow("SELECT id FROM bale_payment_requests WHERE username=$1 AND request_type='buy' AND status IN ('awaiting_receipt','pending_review')", username)
        if existing or pending:
            await send(chat, "این نام کاربری قبلاً استفاده شده یا درخواست فعالی دارد. نام دیگری وارد کنید:", CANCEL_MENU); return True
        await db.clear_state(uid)
        await create_payment(uid, chat, data.get('schoolName',''), username, 'buy')
        return True
    if state == 'renew_code':
        row = await db.fetchrow("SELECT id,school_name,username FROM admins WHERE UPPER(subscription_code)=$1", text.upper())
        if not row:
            await send(chat, "❌ کد اشتراک پیدا نشد. دوباره وارد کنید:", CANCEL_MENU); return True
        pending = await db.fetchrow("SELECT id FROM bale_payment_requests WHERE admin_id=$1 AND request_type='renew' AND status IN ('awaiting_receipt','pending_review')", row['id'])
        if pending:
            await send(chat, "برای این مدرسه درخواست تمدید در حال بررسی وجود دارد.", MAIN); await db.clear_state(uid); return True
        await db.clear_state(uid); await create_payment(uid, chat, row['school_name'], row['username'], 'renew', row['id']); return True
    if state == 'waiting_receipt':
        has_photo = bool(message.get('photo')); has_doc = bool(message.get('document')); has_text = bool(message.get('text'))
        if not (has_photo or has_doc or has_text):
            await send(chat, "لطفاً تصویر رسید، فایل رسید یا توضیحات پرداخت را ارسال کنید."); return True
        req_id = int(data.get('requestId',0)); kind = 'photo' if has_photo else 'document' if has_doc else 'text'
        result = await db.fetchrow("""UPDATE bale_payment_requests SET status='pending_review',receipt_chat_id=$2,receipt_message_id=$3,receipt_type=$4,updated_at=NOW() WHERE id=$1 AND bale_user_id=$5 AND status='awaiting_receipt' RETURNING id""", req_id, chat, int(message.get('message_id',0)), kind, uid)
        await db.clear_state(uid)
        await send(chat, "📨 رسید شما دریافت شد. پس از بررسی، نتیجه اطلاع داده می‌شود." if result else "درخواست پرداخت فعالی برای ثبت رسید پیدا نشد.", MAIN)
        if result and settings.owner_id:
            await send(settings.owner_id, f"📨 رسید جدید ثبت شد. شماره درخواست: {req_id}\nکاربر بله: {uid}")
        return True
    if state == 'teacher_add_username':
        username = text.removeprefix('@')
        if not re.fullmatch(r'[\w.\-]{3,50}', username, re.UNICODE):
            await send(chat, 'نام کاربری باید ۳ تا ۵۰ کاراکتر باشد. دوباره وارد کنید:', CANCEL_MENU); return True
        await db.set_state(uid, 'teacher_add_password', {**data, 'username': username})
        await send(chat, 'رمز اولیه معلم را وارد کنید (حداقل ۶ کاراکتر):', CANCEL_MENU); return True
    if state == 'teacher_add_password':
        if len(text) < 6:
            await send(chat, 'رمز باید حداقل ۶ کاراکتر باشد. دوباره وارد کنید:', CANCEL_MENU); return True
        await db.set_state(uid, 'teacher_add_school', {**data, 'password': text})
        await send(chat, 'نام مدرسه/واحد آموزشی را وارد کنید یا - بفرستید:', CANCEL_MENU); return True
    if state == 'teacher_add_school':
        role = await db.get_active_role(uid)
        actor, _ = await actor_for(uid, role)
        if not actor or actor['role'] != 'admin':
            await send(chat, 'این عملیات فقط برای مدیر مدرسه مجاز است.', DAILY); await db.clear_state(uid); return True
        result = await school_api.request_full('POST','/api/admin/teachers',actor,body={'username':data['username'],'password':data['password'],'schoolName':'' if text=='-' else text})
        await db.clear_state(uid)
        teacher = result.get('teacher', result) if isinstance(result,dict) else result
        await send(chat, '✅ معلم ایجاد شد.\n' + _fmt(teacher), TEACHER_MENU); return True
    if state == 'feedback':
        if len(text) < 3:
            await send(chat, "لطفاً توضیح کامل‌تری ارسال کنید:", CANCEL_MENU); return True
        await db.clear_state(uid)
        if settings.report_channel_id:
            await send(settings.report_channel_id, f"📨 پیام کاربر\nشناسه: {uid}\nنوع: {data.get('kind','سایر')}\n\n{text}")
        if settings.owner_id and settings.owner_id != settings.report_channel_id:
            await send(settings.owner_id, f"📨 پیام کاربر {uid}\nنوع: {data.get('kind','سایر')}\n\n{text}")
        await send(chat, "✅ پیام شما ثبت شد. سپاس از بازخوردتان.", MAIN); return True
    if state == 'task_title':
        await db.set_state(uid, 'task_description', {**data,'title':text})
        await send(chat, "توضیحات وظیفه را وارد کنید یا - بفرستید:", CANCEL_MENU); return True
    if state == 'task_description':
        await db.set_state(uid, 'task_due', {**data,'description':'' if text=='-' else text})
        await send(chat, "تاریخ سررسید را به شکل YYYY-MM-DD وارد کنید یا - برای امروز:", CANCEL_MENU); return True
    if state == 'task_due':
        due = school_today().isoformat() if text=='-' else text
        try:
            date.fromisoformat(due)
        except ValueError:
            await send(chat, "تاریخ معتبر نیست؛ نمونه: 2026-12-12", CANCEL_MENU); return True
        result = await daily_call(uid, data.get('role'), 'POST', '/tasks', body={'title':data['title'],'description':data.get('description',''),'dueDate':due})
        await db.clear_state(uid)
        if result is not None: await send(chat, "✅ وظیفه ثبت شد.", DAILY)
        return True
    if state == 'event_title':
        actor, _ = await actor_for(uid, await db.get_active_role(uid))
        if not actor or actor['role'] != 'admin':
            await send(chat, 'ثبت رویداد سراسری فقط برای مدیر مدرسه مجاز است.', DAILY); await db.clear_state(uid); return True
        await db.set_state(uid,'event_date',{**data,'title':text})
        await send(chat,"تاریخ رویداد را به شکل YYYY-MM-DD وارد کنید:",CANCEL_MENU); return True
    if state == 'event_date':
        try:
            event_day = date.fromisoformat(text)
            if event_day < school_today(): raise ValueError("past date")
        except ValueError:
            await send(chat,"تاریخ باید معتبر و امروز یا آینده باشد؛ نمونه: 2026-12-12",CANCEL_MENU); return True
        await db.set_state(uid,'event_description',{**data,'date':text})
        await send(chat,"توضیحات رویداد را وارد کنید یا - بفرستید:",CANCEL_MENU); return True
    if state == 'event_description':
        result = await daily_call(uid,data.get('role'),'POST','/calendar',body={'title':data['title'],'startsAt':data['date'] + 'T09:00:00+03:30','description':'' if text=='-' else text})
        await db.clear_state(uid)
        if result is not None: await send(chat,"✅ رویداد ثبت شد.",DAILY)
        return True
    if state == 'announcement':
        actor, _ = await actor_for(uid, await db.get_active_role(uid))
        if not actor or actor['role'] != 'admin':
            await send(chat, 'ارسال اعلام همگانی فقط برای مدیر مدرسه مجاز است.', DAILY); await db.clear_state(uid); return True
        await db.clear_state(uid)
        result = await daily_call(uid,data.get('role'),'POST','/notifications/broadcast',body={'title':'اعلام مدرسه','message':text,'type':'announcement'})
        if result is not None: await send(chat,"✅ اعلام مدرسه ثبت و برای مخاطبان مجاز ارسال شد.",DAILY)
        return True
    return False

async def create_payment(uid: str, chat: str, school_name: str, username: str, request_type: str, admin_id=None):
    row = await db.fetchrow("""INSERT INTO bale_payment_requests(bale_user_id,admin_id,school_name,username,request_type,amount_toman,status)
        VALUES($1,$2,$3,$4,$5,$6,'awaiting_receipt') RETURNING id""", uid, admin_id, school_name, username, request_type, settings.subscription_price)
    template = await db.fetchrow("SELECT chat_id,message_id FROM bale_payment_templates WHERE status='captured' ORDER BY created_at DESC LIMIT 1")
    if not template:
        await send(chat, "درخواست شما ثبت شد، اما هنوز فاکتور پرداخت توسط مدیر سامانه ثبت نشده است. بعداً دوباره تلاش کنید.", MAIN); return
    await bale.call('forwardMessage', {'chat_id':chat,'from_chat_id':str(template['chat_id']),'message_id':int(template['message_id'])})
    await db.set_state(uid,'waiting_receipt',{'requestId':int(row['id'])})
    await send(chat, f"فاکتور {'خرید' if request_type=='buy' else 'تمدید'} اشتراک به مبلغ {settings.subscription_price:,} تومان ارسال شد.\nپس از پرداخت، تصویر یا فایل رسید را همین‌جا ارسال کنید.")

async def handle_message(message: dict):
    user, chat_obj = message.get('from'), message.get('chat')
    if not user or not chat_obj: return
    uid, chat = str(user['id']), str(chat_obj['id'])
    await db.remember_user(user)
    text = (message.get('text') or '').strip()
    state, data = await db.get_state(uid)
    if text == B['CANCEL'] or text == '/cancel':
        await db.clear_state(uid); await send(chat,"عملیات لغو شد.",MAIN); return
    if text == B['BACK_DAILY']:
        await db.clear_state(uid); await show_daily_menu(chat); return
    if state and await process_state(message,state,data): return
    if re.fullmatch(r'\d{6}', text.translate(str.maketrans('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩','01234567890123456789'))):
        handled, response = await consume_link_code(text,uid,chat)
        if handled: await send(chat,response,MAIN); return
    if text in ['/start','/menu','منو']:
        await send(chat,"سلام! به ربات مدیریت مدرسه خوش آمدید.\nبرای اتصال حساب، خرید اشتراک یا استفاده از دستیار روزانه یکی از گزینه‌ها را انتخاب کنید.",MAIN); return
    if text == B['BUY'] or text == '/buy':
        already = await db.fetchrow("SELECT id FROM bale_account_links WHERE bale_user_id=$1 AND role='admin' LIMIT 1", uid)
        if not already:
            already = await db.fetchrow("SELECT id FROM bale_payment_requests WHERE bale_user_id=$1 AND request_type='buy' AND status='approved' LIMIT 1", uid)
        if already:
            await send(chat, "این حساب قبلاً خرید مدرسه داشته است؛ برای ادامه از گزینه تمدید اشتراک استفاده کنید.", MAIN); return
        await db.set_state(uid,'buy_school_name',{}); await send(chat,"🏫 نام مدرسه را وارد کنید:",CANCEL_MENU); return
    if text == B['RENEW'] or text == '/renew':
        await db.set_state(uid,'renew_code',{}); await send(chat,"🔑 کد اشتراک مدرسه را وارد کنید:",CANCEL_MENU); return
    if text == B['LINK']:
        await send(chat, "🔗 برای اتصال بله، از پنل سایت وارد «دستیار روزانه ← اتصال بله» شوید، کد شش‌رقمی بسازید و سپس یکی از نقش‌های زیر را انتخاب کرده و کد را همین‌جا بفرستید.", LINK_MENU); return
    if text == B['HELP_DAILY']:
        await send(chat, "❔ راهنمای دستیار روزانه\n\n🖥 میزکار: خلاصه فعالیت‌ها و وظایف امروز\n🗓 تقویم: مناسبت‌های امروز و آینده\n📚 برنامه کلاسی: برنامه ثبت‌شده کلاس‌ها\n📝 وظایف: مشاهده، ثبت، تکمیل و لغو وظیفه\n📊 گزارش‌ها: گزارش روزانه، هفتگی، ماهانه و سالانه\n⚙️ تنظیمات: زمان اعلان‌ها و یادآوری حضور و غیاب\n📣 اعلام‌ها: مشاهده اعلان‌ها و برای مدیر ارسال اطلاعیه\n🔗 اتصال بله: راهنمای اتصال حساب سایت به ربات", DAILY); return
    if text == B['HELP']:
        await send(chat,"📌 راهنمای خرید و تمدید\n۱. خرید یا تمدید اشتراک را انتخاب کنید.\n۲. اطلاعات درخواستی را وارد کنید.\n۳. فاکتور برای شما ارسال می‌شود.\n۴. پس از پرداخت، تصویر یا فایل رسید را ارسال کنید.\n۵. نتیجه بررسی اطلاع‌رسانی می‌شود.\n\nمبلغ اشتراک سالانه: {:,} تومان".format(settings.subscription_price),MAIN); return
    if text in (B['CONNECT_ADMIN'],B['CONNECT_TEACHER']):
        await db.set_state(uid,'link_code',{})
        await send(chat,"برای اتصال، از داخل حساب کاربری مدرسه کد یک‌بارمصرف اتصال بله را دریافت کنید و کد ۶ رقمی را همین‌جا بفرستید. کد پس از ۱۰ دقیقه منقضی می‌شود.",CANCEL_MENU); return
    if text == B['SUGGEST']:
        await db.set_state(uid,'feedback',{'kind':'پیشنهاد قابلیت'})
        await send(chat,"چه قابلیتی پیشنهاد می‌کنید؟ توضیحات را ارسال کنید:",CANCEL_MENU); return
    if text == B['FEEDBACK']:
        await send(chat,"نوع پیام را انتخاب کنید:",FEEDBACK_MENU); return
    if text in (B['FEEDBACK_BUG'],B['FEEDBACK_PROBLEM'],B['FEEDBACK_SUGGESTION'],B['FEEDBACK_OTHER']):
        kind = {B['FEEDBACK_BUG']:'گزارش خطا',B['FEEDBACK_PROBLEM']:'گزارش مشکل',B['FEEDBACK_SUGGESTION']:'پیشنهاد قابلیت',B['FEEDBACK_OTHER']:'سایر موارد'}[text]
        await db.set_state(uid,'feedback',{'kind':kind}); await send(chat,"متن پیام خود را ارسال کنید:",CANCEL_MENU); return
    if text in (B['WORKSPACE'],B['TASKS'],B['CALENDAR'],B['SCHEDULE'],B['REPORTS'],B['ANNOUNCEMENTS'],B['SETTINGS'], '/daily'):
        if text == B['WORKSPACE'] or text == '/daily': await show_workspace(chat,None)
        elif text == B['TASKS']: await show_tasks(chat,None)
        elif text == B['CALENDAR']: await show_calendar(chat,None)
        elif text == B['SCHEDULE']: await show_schedule(chat,None)
        elif text == B['REPORTS']: await show_reports(chat,None)
        elif text == B['ANNOUNCEMENTS']: await show_announcements(chat,None)
        elif text == B['SETTINGS']: await show_settings(chat,None)
        return
    if text == B['TEACHER_ADD']:
        actor, _ = await actor_for(uid, await db.get_active_role(uid))
        if not actor or actor['role'] != 'admin': await send(chat,'این عملیات فقط برای مدیر مدرسه مجاز است.',DAILY); return
        await db.set_state(uid,'teacher_add_username',{}); await send(chat,'نام کاربری معلم جدید را وارد کنید:',CANCEL_MENU); return
    if text == B['TEACHER_LIST']:
        actor, _ = await actor_for(uid, await db.get_active_role(uid))
        if not actor or actor['role'] != 'admin': await send(chat,'این عملیات فقط برای مدیر مدرسه مجاز است.',DAILY); return
        result = await school_api.request_full('GET','/api/admin/teachers',actor)
        await send(chat,'📋 فهرست معلمان\n\n'+_fmt(result.get('teachers',[])),TEACHER_MENU); return
    if text in (B['ROLE_ADMIN'],B['ROLE_TEACHER']):
        role = 'admin' if text == B['ROLE_ADMIN'] else 'teacher'
        actor, accounts = await actor_for(uid,role)
        if not actor: await send(chat,"این نقش به حساب بله شما متصل نیست.",MAIN); return
        await db.set_active_role(uid,role); await send(chat,f"نقش فعال روی {'مدیر' if role=='admin' else 'معلم'} تنظیم شد.",DAILY); return
    if text == B['BACK_DAILY']:
        await show_daily_menu(chat); return
    if text == B['BACK']:
        await send(chat,"منوی اصلی:",MAIN); return
    if text == B['ADD_TASK']:
        await db.set_state(uid,'task_title',{}); await send(chat,"عنوان وظیفه را وارد کنید:",CANCEL_MENU); return
    if text == B['ADD_EVENT']:
        await db.set_state(uid,'event_title',{}); await send(chat,"عنوان رویداد را وارد کنید:",CANCEL_MENU); return
    if text == B['SEND_ANN']:
        await db.set_state(uid,'announcement',{}); await send(chat,"متن اعلامیه مدرسه را وارد کنید:",CANCEL_MENU); return
    if text in (B['MORNING'],B['REMINDER'],B['EVENING'],B['ATTENDANCE']):
        actor, accounts = await actor_for(uid)
        if not actor:
            await send(chat,"برای تغییر تنظیمات، ابتدا نقش فعال را انتخاب کنید:",ROLE); return
        pref = await school_api.request('GET','/preferences',actor)
        if text == B['ATTENDANCE']:
            if actor['role'] != 'teacher':
                await send(chat,'تنظیم یادآور حضور و غیاب فقط برای حساب معلم در دسترس است.',SETTINGS_MENU); return
            current = await school_api.request('GET','/attendance-reminders',actor)
            enabled = not bool(current.get('enabled', True))
            updated = await school_api.request('PUT','/attendance-reminders',actor,body={'enabled':enabled,'reminderTime':str(current.get('reminder_time','08:00'))[:5],'weekdays':current.get('weekdays',[6,0,1,2,3])})
        else:
            key = {B['MORNING']:'morning_enabled',B['REMINDER']:'reminder_enabled',B['EVENING']:'evening_enabled'}[text]
            current = bool(pref.get(key, True)) if isinstance(pref,dict) else True
            updated = await school_api.request('PATCH','/preferences',actor,body={key:not current})
            enabled = not current
        menu = SETTINGS_MENU if actor['role'] == 'teacher' else ADMIN_SETTINGS_MENU
        await send(chat,f"تنظیم {text} {'روشن' if enabled else 'خاموش'} شد.\n\n{_fmt(updated)}",menu); return
    read_match = re.fullmatch(r'/read_notification\s+(\d+)', text)
    if read_match:
        result = await daily_call(uid, None, 'POST', f"/notifications/{read_match.group(1)}/read", body={})
        if result is not None: await send(chat, "✅ اعلان به‌عنوان خوانده‌شده علامت خورد.", ANNOUNCEMENTS_READ_MENU)
        return
    if text.startswith('/report_'):
        period = {'/report_day':'daily','/report_week':'weekly','/report_month':'monthly','/report_year':'yearly'}.get(text.split()[0])
        if period:
            data = await daily_call(uid,None,'GET','/reports',params={'period':period})
            if data is not None: await send(chat,f"📊 گزارش {period}\n\n{_fmt(data)}",DAILY)
            return
    # فرمان‌های تکمیل/لغو وظیفه از شناسه
    match = re.fullmatch(r'/(complete|cancel)_task\s+(\d+)',text)
    if match:
        action, task_id = match.groups(); endpoint = f"/tasks/{task_id}/{'complete' if action=='complete' else 'cancel'}"
        data = await daily_call(uid,None,'POST',endpoint)
        if data is not None: await send(chat,"✅ عملیات روی وظیفه انجام شد.",TASK_MENU)
        return
    await send(chat,"متوجه درخواست نشدم. از دکمه‌های منو استفاده کنید یا /start را بفرستید.",MAIN)

async def handle_callback(callback: dict):
    try: await bale.answer_callback(callback['id'])
    except Exception: log.exception('callback answer failed')
