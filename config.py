"""تنظیمات ربات مستقل بله برای سامانه مدیریت مدرسه."""
from __future__ import annotations
import os
from dataclasses import dataclass
from dotenv import load_dotenv

load_dotenv()


def _bool(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    return default if value is None else value.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    bale_bot_token: str = os.getenv("BALE_BOT_TOKEN", "")
    database_url: str = os.getenv("DATABASE_URL", os.getenv("SUPABASE_DB_URL", ""))
    jwt_secret: str = os.getenv("JWT_SECRET", "")
    api_base_url: str = os.getenv("SCHOOL_API_BASE_URL", "https://madrase-man.onrender.com").rstrip("/")
    owner_id: str = os.getenv("BALE_OWNER_ID", "")
    report_channel_id: str = os.getenv("BALE_REPORT_CHANNEL_ID", "")
    subscription_price: int = int(os.getenv("SUBSCRIPTION_PRICE_TOMAN", "150000"))
    timezone: str = os.getenv("BOT_TIMEZONE", "Asia/Tehran")
    poll_timeout: int = int(os.getenv("BALE_POLL_TIMEOUT", "30"))
    request_timeout: int = int(os.getenv("HTTP_TIMEOUT", "40"))
    log_level: str = os.getenv("LOG_LEVEL", "INFO")
    allow_direct_db: bool = _bool("ALLOW_DIRECT_DB", True)

    def validate(self) -> None:
        missing = []
        if not self.bale_bot_token: missing.append("BALE_BOT_TOKEN")
        if not self.database_url: missing.append("DATABASE_URL")
        if not self.jwt_secret: missing.append("JWT_SECRET")
        if missing:
            raise RuntimeError("متغیرهای ضروری تنظیم نشده‌اند: " + ", ".join(missing))
        if len(self.jwt_secret) < 16:
            raise RuntimeError("JWT_SECRET تنظیم‌شده کوتاه یا نامعتبر است.")


settings = Settings()
