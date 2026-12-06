use omniview_core::AppError;
use rusqlite::{Connection, OpenFlags};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

const V001_INIT_SQL: &str = include_str!("../migrations/V001__init.sql");
const V002_READING_VIEW_STATE_SQL: &str =
    include_str!("../migrations/V002__reading_view_state.sql");

/// Opens the primary read-write SQLite connection, enforces mandatory PRAGMAs, and applies forward-only migrations.
pub fn open_and_migrate(db_path: &Path) -> Result<Connection, AppError> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| AppError::internal(format!("create db dir: {e}")))?;
    }

    let conn =
        Connection::open(db_path).map_err(|e| AppError::internal(format!("sqlite open: {e}")))?;
    apply_and_verify_pragmas(&conn)?;
    run_migrations(&conn)?;
    Ok(conn)
}

/// Opens a dedicated read-only SQLite connection for the WAL reader pool and verifies `query_only = ON`.
pub fn open_readonly(db_path: &Path) -> Result<Connection, AppError> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| AppError::internal(format!("sqlite open readonly: {e}")))?;
    apply_and_verify_readonly_pragmas(&conn)?;
    Ok(conn)
}

fn apply_and_verify_readonly_pragmas(conn: &Connection) -> Result<(), AppError> {
    conn.execute_batch(
        "PRAGMA query_only = ON;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|e| AppError::internal(format!("set readonly pragmas: {e}")))?;

    let query_only: i64 = conn
        .query_row("PRAGMA query_only;", [], |row| row.get(0))
        .map_err(|e| AppError::internal(format!("verify query_only: {e}")))?;
    let fk: i64 = conn
        .query_row("PRAGMA foreign_keys;", [], |row| row.get(0))
        .map_err(|e| AppError::internal(format!("verify readonly foreign_keys: {e}")))?;
    let timeout: i64 = conn
        .query_row("PRAGMA busy_timeout;", [], |row| row.get(0))
        .map_err(|e| AppError::internal(format!("verify readonly busy_timeout: {e}")))?;

    if query_only != 1 || fk != 1 || timeout != 5000 {
        return Err(AppError::internal(format!(
            "readonly pragma verification failed: query_only={query_only}, fk={fk}, busy_timeout={timeout}"
        )));
    }
    Ok(())
}

fn apply_and_verify_pragmas(conn: &Connection) -> Result<(), AppError> {
    let journal_mode: String = conn
        .query_row("PRAGMA journal_mode = WAL;", [], |row| row.get(0))
        .map_err(|e| AppError::internal(format!("pragma journal_mode: {e}")))?;
    if !journal_mode.eq_ignore_ascii_case("wal") {
        return Err(AppError::internal(format!(
            "expected WAL journal_mode, got {journal_mode}"
        )));
    }

    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|e| AppError::internal(format!("set pragmas: {e}")))?;

    let fk: i64 = conn
        .query_row("PRAGMA foreign_keys;", [], |row| row.get(0))
        .map_err(|e| AppError::internal(format!("verify foreign_keys: {e}")))?;
    let timeout: i64 = conn
        .query_row("PRAGMA busy_timeout;", [], |row| row.get(0))
        .map_err(|e| AppError::internal(format!("verify busy_timeout: {e}")))?;

    if fk != 1 || timeout != 5000 {
        return Err(AppError::internal(format!(
            "pragma verification failed: fk={fk}, busy_timeout={timeout}"
        )));
    }
    Ok(())
}

fn run_migrations(conn: &Connection) -> Result<(), AppError> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version     INTEGER PRIMARY KEY,
            applied_at  INTEGER NOT NULL
        );",
        [],
    )
    .map_err(|e| AppError::internal(format!("create schema_migrations: {e}")))?;

    let applied_v1: Option<i64> = conn
        .query_row(
            "SELECT version FROM schema_migrations WHERE version = 1;",
            [],
            |row| row.get(0),
        )
        .ok();

    if applied_v1.is_none() {
        conn.execute_batch(V001_INIT_SQL)
            .map_err(|e| AppError::internal(format!("apply V001: {e}")))?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        conn.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?1);",
            [now],
        )
        .map_err(|e| AppError::internal(format!("record V001: {e}")))?;
    }

    let applied_v2: Option<i64> = conn
        .query_row(
            "SELECT version FROM schema_migrations WHERE version = 2;",
            [],
            |row| row.get(0),
        )
        .ok();

    if applied_v2.is_none() {
        let mut stmt = conn
            .prepare("PRAGMA table_info(reading_states);")
            .map_err(|e| AppError::internal(format!("pragma table_info: {e}")))?;
        let col_names = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| AppError::internal(format!("read table_info: {e}")))?;
        let mut has_view_state = false;
        for col in col_names {
            if col
                .map_err(|e| AppError::internal(format!("col name: {e}")))?
                .eq_ignore_ascii_case("view_state_json")
            {
                has_view_state = true;
                break;
            }
        }
        drop(stmt);

        if !has_view_state {
            conn.execute_batch(V002_READING_VIEW_STATE_SQL)
                .map_err(|e| AppError::internal(format!("apply V002: {e}")))?;
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        conn.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (2, ?1);",
            [now],
        )
        .map_err(|e| AppError::internal(format!("record V002: {e}")))?;
    }
    Ok(())
}
