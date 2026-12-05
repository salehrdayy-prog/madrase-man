"""نقطه ورود ربات مستقل بله؛ دریافت به روش long polling."""
from __future__ import annotations
import asyncio, logging, signal
from config import settings
from database import db
from services import bale, school_api, notification_worker
from handlers import handle_message, handle_callback

logging.basicConfig(level=getattr(logging, settings.log_level.upper(), logging.INFO),
                    format='%(asctime)s | %(levelname)s | %(name)s | %(message)s')
log = logging.getLogger('school-bale-python')

async def run():
    settings.validate()
    await db.connect()
    await bale.start()
    await school_api.start()
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try: loop.add_signal_handler(sig, stop.set)
        except NotImplementedError: pass
    worker = asyncio.create_task(notification_worker(stop), name='notification-worker')
    offset = None
    log.info('ربات بله با Python شروع به کار کرد.')
    try:
        while not stop.is_set():
            try:
                updates = await bale.get_updates(offset)
                for update in updates or []:
                    offset = int(update['update_id']) + 1
                    try:
                        if update.get('message'):
                            await handle_message(update['message'])
                        elif update.get('callback_query'):
                            await handle_callback(update['callback_query'])
                    except Exception:
                        log.exception('پردازش update شماره %s ناموفق بود', update.get('update_id'))
                        msg = update.get('message') or {}
                        chat = (msg.get('chat') or {}).get('id')
                        if chat:
                            try: await bale.send(chat, '⚠️ هنگام اجرای درخواست خطایی رخ داد. لطفاً دوباره تلاش کنید.')
                            except Exception: pass
            except asyncio.CancelledError: raise
            except Exception:
                log.exception('خطا در دریافت پیام‌ها از بله')
                try: await asyncio.wait_for(stop.wait(), timeout=5)
                except asyncio.TimeoutError: pass
    finally:
        stop.set(); worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
        await bale.close()
        await db.close()
        log.info('ربات متوقف شد.')

if __name__ == '__main__':
    try: asyncio.run(run())
    except KeyboardInterrupt: pass
