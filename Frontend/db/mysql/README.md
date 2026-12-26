# MySQL schema (standalone)

`schema.sql` is a standalone MySQL 8.0.16+ mirror of the project's SQLite schema
(`Frontend/db/migrations/`, through `016_post_attachments`). It is **not wired into
the application** — the app continues to use SQLite only.

## Create the database

```sh
mysql -u root -p < Frontend/db/mysql/schema.sql
```

The script creates the `socialai` database (utf8mb4) and all 28 tables, indexes,
foreign keys and CHECK constraints. It is safe to re-run (`CREATE TABLE IF NOT
EXISTS`, `INSERT IGNORE`).

If the database already exists and your MySQL user lacks `CREATE DATABASE`
privileges, remove the `CREATE DATABASE` / `USE` lines at the top and run it
against your chosen database.

## SQLite → MySQL mapping

| SQLite | MySQL |
| --- | --- |
| `TEXT` ids | `VARCHAR(64)` (indexable with utf8mb4) |
| ISO-8601 timestamp strings | `DATETIME(3)` |
| `YYYY-MM-DD` date strings | `DATE` |
| `0`/`1` integer flags | `TINYINT(1)` |
| JSON-in-`TEXT` columns | `LONGTEXT` with `DEFAULT ('[]')` |
| `lower(name)` unique indexes | case-insensitive `utf8mb4_unicode_ci` collation |
| `ifnull(client_id, '')` unique indexes | stored generated `*_key` columns |
| partial unique index on `event_code` + year | stored generated `start_year` + `UNIQUE (event_code, start_year)` |
| `COLLATE NOCASE` username | case-insensitive `utf8mb4_unicode_ci` collation |
