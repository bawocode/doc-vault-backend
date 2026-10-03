"""Postgres access as docvault_worker: every transaction sets app.user_id so RLS scopes it (ADR-0007)."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from psycopg import AsyncConnection
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool


class Database:
    def __init__(self, url: str, max_size: int) -> None:
        self.pool = AsyncConnectionPool(
            url,
            min_size=0,
            max_size=max_size,
            open=False,
            kwargs={"row_factory": dict_row, "autocommit": False},
        )

    async def open(self) -> None:
        await self.pool.open(wait=False)

    async def close(self) -> None:
        await self.pool.close()

    @asynccontextmanager
    async def user_tx(self, user_id: str) -> AsyncIterator[AsyncConnection[dict[str, object]]]:
        """One short transaction scoped to `user_id`. Never hold it across downloads or conversion."""
        async with self.pool.connection() as conn, conn.transaction():
            await conn.execute("select set_config('app.user_id', %s, true)", (user_id,))
            yield conn  # type: ignore[misc]
