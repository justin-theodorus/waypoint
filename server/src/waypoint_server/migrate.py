from importlib.resources import files

from psycopg import AsyncConnection

# Any fixed number, so that two servers starting at once do not migrate at the same time.
MIGRATION_LOCK = 7_291_145


async def migrate(connection: AsyncConnection) -> list[str]:
    """Apply the numbered SQL files not applied yet, all or none, and return their names."""
    scripts = sorted(
        (file for file in files("waypoint_server.migrations").iterdir() if file.name[0].isdigit()),
        key=lambda file: file.name,
    )
    async with connection.transaction():
        await connection.execute("SELECT pg_advisory_xact_lock(%s)", [MIGRATION_LOCK])
        await connection.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)"
        )
        rows = await (await connection.execute("SELECT name FROM schema_migrations")).fetchall()
        applied = {name for (name,) in rows}
        new = [script for script in scripts if script.name not in applied]
        for script in new:
            await connection.execute(script.read_bytes())
            await connection.execute(
                "INSERT INTO schema_migrations (name) VALUES (%s)", [script.name]
            )
    return [script.name for script in new]
