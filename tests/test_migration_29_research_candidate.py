"""Migration 29 defines the research_candidate table (deep research, §4.4).

Applied to an embedded SurrealDB that already carries unrelated data, as the
migration playbook requires: the new table must coexist with existing rows and
never require an empty database.
"""

from typing import Any

import pytest
from surrealdb import AsyncSurreal

from open_notebook.database.async_migrate import AsyncMigrationManager


def migration_29() -> tuple[Any, Any]:
    manager = AsyncMigrationManager()
    # Migration 29 is index 28: the lists must stay aligned with the files.
    assert len(manager.up_migrations) == len(manager.down_migrations) == 29
    up, down = manager.up_migrations[28], manager.down_migrations[28]
    assert "research_candidate" in up.sql
    assert "REMOVE TABLE" in down.sql
    return up, down


@pytest.mark.asyncio
async def test_migration_29_creates_the_table_and_keeps_existing_data() -> None:
    up, _ = migration_29()
    db: Any
    async with AsyncSurreal("mem://") as db:
        await db.use("research_29", "existing_data")
        # Unrelated data as a version-28 install would hold it.
        await db.query(
            "CREATE notebook:legacy SET name = 'Legacy notebook',"
            " description = 'must survive';"
        )

        await db.query(up.sql)

        # A candidate row persists; the declared defaults apply.
        await db.query(
            "CREATE research_candidate:1 SET session_id = 'session-1',"
            " url = 'https://docs.example.com/page', domain = 'docs.example.com';"
        )
        rows = await db.query("SELECT * FROM research_candidate;")
        assert len(rows) == 1
        row = rows[0]
        assert str(row["id"]) == "research_candidate:1"
        assert row["url"] == "https://docs.example.com/page"
        assert row["session_id"] == "session-1"
        assert row["selected"] is False
        assert row["already_imported"] is False
        assert row.get("title") is None
        assert row.get("full_text") is None
        assert row.get("source_id") is None

        # Existing unrelated data survives the migration.
        notebooks = await db.query("SELECT * FROM notebook;")
        assert notebooks[0]["name"] == "Legacy notebook"

        # The definition statements are all IF NOT EXISTS: idempotent.
        await db.query(up.sql)
        again = await db.query("SELECT * FROM research_candidate;")
        assert len(again) == 1


@pytest.mark.asyncio
async def test_migration_29_down_drops_the_table_and_can_reapply() -> None:
    up, down = migration_29()
    db: Any
    async with AsyncSurreal("mem://") as db:
        await db.use("research_29", "rollback")
        await db.query(up.sql)
        await db.query(
            "CREATE research_candidate:1 SET session_id = 'session-1',"
            " url = 'https://docs.example.com/page', domain = 'docs.example.com',"
            " selected = true, full_text = 'Text of the page';"
        )

        await db.query(down.sql)

        rows = await db.query("SELECT * FROM research_candidate;")
        assert rows == []

        # Rolling back twice must not explode.
        await db.query(down.sql)

        # And the feature can be installed again afterwards.
        await db.query(up.sql)
        rows = await db.query("SELECT * FROM research_candidate;")
        assert rows == []
