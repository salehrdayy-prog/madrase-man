"""لایه PostgreSQL؛ فقط جداول اختصاصی ربات را ایجاد می‌کند و جداول سامانه را تغییر نمی‌دهد."""
from __future__ import annotations
import json
import logging
import asyncpg
from typing import Any
from config import settings

log = logging.getLogger(__name__)

class Database:
    def __init__(self) -> None:
        self.pool: asyncpg.Pool | None = None

    async def connect(self) -> None:
        self.pool = await asyncpg.create_pool(
            dsn=settings.database_url,
            min_size=1,
            max_size=8,
            command_timeout=30,
            ssl="require" if "supabase" in settings.database_url else None,
        )
        await self.ensure_bot_tables()

    async def close(self) -> None:
        if self.pool:
            await self.pool.close()
            self.pool = None

    def require_pool(self) -> asyncpg.Pool:
        if not self.pool:
            raise RuntimeError("اتصال پایگاه داده برقرار نیست.")
        return self.pool

    async def ensure_bot_tables(self) -> None:
        sql = """
        CREATE TABLE IF NOT EXISTS bale_bot_users (
          user_id TEXT PRIMARY KEY, first_name TEXT, username TEXT,
          last_seen TIMESTAMP DEFAULT NOW(), created_at TIMESTAMP DEFAULT NOW(),
          active_role TEXT
        );
        ALTER TABLE bale_bot_users ADD COLUMN IF NOT EXISTS active_role TEXT;
        CREATE TABLE IF NOT EXISTS bale_bot_states (
          user_id TEXT PRIMARY KEY, state TEXT NOT NULL,
          data JSONB DEFAULT '{}'::jsonb, updated_at TIMESTAMP DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS bale_payment_templates (
          id BIGSERIAL PRIMARY KEY, update_id BIGINT UNIQUE NOT NULL,
          chat_id TEXT NOT NULL, message_id BIGINT NOT NULL, sender_id TEXT NOT NULL,
          message_type TEXT, message_data JSONB DEFAULT '{}'::jsonb,
          status TEXT DEFAULT 'captured', created_at TIMESTAMP DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS bale_payment_templates (
          id BIGSERIAL PRIMARY KEY, update_id BIGINT UNIQUE NOT NULL,
          chat_id TEXT NOT NULL, message_id BIGINT NOT NULL, sender_id TEXT NOT NULL,
          message_type TEXT, message_data JSONB DEFAULT '{}'::jsonb,
          status TEXT DEFAULT 'captured', created_at TIMESTAMP DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS bale_payment_requests (
          id BIGSERIAL PRIMARY KEY, bale_user_id TEXT NOT NULL, admin_id INTEGER,
          school_name VARCHAR(255) NOT NULL, username VARCHAR(255),
          request_type VARCHAR(20) NOT NULL, amount_toman INTEGER NOT NULL DEFAULT 150000,
          status VARCHAR(30) NOT NULL DEFAULT 'awaiting_receipt', receipt_chat_id TEXT,
          receipt_message_id BIGINT, receipt_type TEXT, created_at TIMESTAMP DEFAULT NOW(),
          updated_at TIMESTAMP DEFAULT NOW(), reviewed_at TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_bale_requests_status_type ON bale_payment_requests(status, request_type);
        CREATE INDEX IF NOT EXISTS idx_bale_requests_user ON bale_payment_requests(bale_user_id);
        CREATE TABLE IF NOT EXISTS bale_account_links (
          id BIGSERIAL PRIMARY KEY, school_id BIGINT NOT NULL, user_id TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin','teacher')), bale_user_id TEXT NOT NULL UNIQUE,
          bale_chat_id TEXT NOT NULL, linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(school_id,user_id,role)
        );
        """
        async with self.require_pool().acquire() as conn:
            await conn.execute(sql)

    async def remember_user(self, user: dict[str, Any]) -> None:
        uid = str(user.get("id", ""))
        if not uid: return
        async with self.require_pool().acquire() as conn:
            await conn.execute(
                """INSERT INTO bale_bot_users(user_id,first_name,username,last_seen)
                   VALUES($1,$2,$3,NOW()) ON CONFLICT(user_id) DO UPDATE SET
                   first_name=EXCLUDED.first_name, username=EXCLUDED.username,last_seen=NOW()""",
                uid, user.get("first_name"), user.get("username"))

    async def set_active_role(self, user_id: str, role: str) -> None:
        async with self.require_pool().acquire() as conn:
            await conn.execute("UPDATE bale_bot_users SET active_role=$2 WHERE user_id=$1", str(user_id), role)

    async def get_active_role(self, user_id: str) -> str | None:
        async with self.require_pool().acquire() as conn:
            return await conn.fetchval("SELECT active_role FROM bale_bot_users WHERE user_id=$1", str(user_id))

    async def set_state(self, user_id: str, state: str, data: dict | None = None) -> None:
        async with self.require_pool().acquire() as conn:
            await conn.execute(
                """INSERT INTO bale_bot_states(user_id,state,data,updated_at)
                   VALUES($1,$2,$3::jsonb,NOW()) ON CONFLICT(user_id) DO UPDATE SET
                   state=EXCLUDED.state,data=EXCLUDED.data,updated_at=NOW()""",
                str(user_id), state, json.dumps(data or {}, ensure_ascii=False))

    async def get_state(self, user_id: str) -> tuple[str | None, dict]:
        async with self.require_pool().acquire() as conn:
            row = await conn.fetchrow("SELECT state,data FROM bale_bot_states WHERE user_id=$1", str(user_id))
        if not row: return None, {}
        data = row["data"] or {}
        if isinstance(data, str): data = json.loads(data)
        return row["state"], dict(data)

    async def clear_state(self, user_id: str) -> None:
        async with self.require_pool().acquire() as conn:
            await conn.execute("DELETE FROM bale_bot_states WHERE user_id=$1", str(user_id))

    async def linked_accounts(self, bale_user_id: str) -> list[dict]:
        async with self.require_pool().acquire() as conn:
            rows = await conn.fetch(
                """SELECT school_id::text AS school_id,user_id,role,bale_chat_id
                   FROM bale_account_links WHERE bale_user_id=$1 ORDER BY role""", str(bale_user_id))
        return [dict(r) for r in rows]

    async def get_actor(self, bale_user_id: str, role: str | None = None) -> dict | None:
        accounts = await self.linked_accounts(bale_user_id)
        if role: return next((a for a in accounts if a["role"] == role), None)
        return accounts[0] if len(accounts) == 1 else None

    async def execute(self, query: str, *args):
        async with self.require_pool().acquire() as conn:
            return await conn.execute(query, *args)

    async def fetch(self, query: str, *args):
        async with self.require_pool().acquire() as conn:
            return await conn.fetch(query, *args)

    async def fetchrow(self, query: str, *args):
        async with self.require_pool().acquire() as conn:
            return await conn.fetchrow(query, *args)


db = Database()
