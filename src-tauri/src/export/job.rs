//! Export orchestration: the driver streams rows on the async runtime while a
//! blocking thread writes them to a `.part` file, renamed into place only on success.

use std::collections::HashSet;
use std::fs::File;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::mpsc;

use super::{io_err, new_writer, ExportFormat, ExportOptions, RecordWriter, WriteSummary};
use crate::drivers::export_stream::StreamChunk;
use crate::drivers::Driver;
use crate::error::AppError;

/// Rows per streamed batch: large enough to amortize channel overhead, small
/// enough that a batch of wide rows stays a few MB.
const BATCH_SIZE: usize = 1_000;
/// Batches buffered between driver and writer (backpressure bound).
const CHANNEL_CAPACITY: usize = 4;
const FILE_BUFFER_BYTES: usize = 1 << 20;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(200);
const CANCEL_POLL_INTERVAL: Duration = Duration::from_millis(100);

pub const CANCELLED: &str = "Export cancelled";

pub struct ExportRequest {
    /// Schema (Postgres) or database (MySQL/MongoDB); `None` = connection's current.
    pub namespace: Option<String>,
    pub tables: Vec<String>,
    pub options: ExportOptions,
    /// A file when exporting one table, a directory when exporting several.
    pub output_path: PathBuf,
}

#[derive(Debug, Clone)]
pub struct ExportProgress {
    pub table_index: usize,
    pub table_count: usize,
    pub table: String,
    /// Rows written so far across the whole job.
    pub rows: u64,
}

#[derive(Debug, Default, Clone, Copy)]
pub struct ExportSummary {
    pub tables: usize,
    pub rows: u64,
    pub dropped_fields: u64,
}

pub type ProgressFn = Arc<dyn Fn(ExportProgress) + Send + Sync>;

/// Export every requested table. Stops at the first failure; tables already
/// written stay on disk, the failing one leaves no file behind.
pub async fn run_export(
    driver: Arc<dyn Driver>,
    request: ExportRequest,
    cancel: Arc<AtomicBool>,
    on_progress: ProgressFn,
) -> Result<ExportSummary, AppError> {
    request.options.validate()?;
    let targets = target_paths(&request.output_path, &request.tables, &request.options)?;
    let table_count = targets.len();
    let mut summary = ExportSummary::default();

    for (table_index, (table, path)) in request.tables.iter().zip(&targets).enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::new(CANCELLED));
        }
        let rows_before = summary.rows;
        let progress = on_progress.clone();
        let table_name = table.clone();
        let report: ProgressFn = Arc::new(move |p: ExportProgress| {
            progress(ExportProgress {
                table_index,
                table_count,
                table: table_name.clone(),
                rows: rows_before + p.rows,
            });
        });
        report(ExportProgress {
            table_index,
            table_count,
            table: table.clone(),
            rows: 0,
        });

        let written = export_table(
            driver.clone(),
            request.namespace.clone(),
            table,
            path,
            &request.options,
            cancel.clone(),
            report,
        )
        .await
        .map_err(|e| {
            if e.0 == CANCELLED {
                e
            } else {
                AppError::new(format!("Table \"{table}\": {e}"))
            }
        })?;

        summary = ExportSummary {
            tables: summary.tables + 1,
            rows: summary.rows + written.rows,
            dropped_fields: summary.dropped_fields + written.dropped_fields,
        };
    }
    Ok(summary)
}

async fn export_table(
    driver: Arc<dyn Driver>,
    namespace: Option<String>,
    table: &str,
    path: &Path,
    options: &ExportOptions,
    cancel: Arc<AtomicBool>,
    report: ProgressFn,
) -> Result<WriteSummary, AppError> {
    let part = part_path(path);
    let file = File::create(&part).map_err(io_err)?;
    let writer = new_writer(
        options,
        table,
        driver.sql_renderer(),
        BufWriter::with_capacity(FILE_BUFFER_BYTES, file),
    )
    .inspect_err(|_| remove_part_file(&part))?;
    let (tx, rx) = mpsc::channel(CHANNEL_CAPACITY);

    let consumer = {
        let cancel = cancel.clone();
        tokio::task::spawn_blocking(move || consume(rx, writer, &cancel, report.as_ref()))
    };
    let sql_export = options.format == ExportFormat::Sql;
    let producer = async move {
        let sent = if sql_export {
            driver
                .stream_table_sql(namespace.as_deref(), table, BATCH_SIZE, &tx)
                .await
        } else {
            driver
                .stream_table(namespace.as_deref(), table, BATCH_SIZE, &tx)
                .await
        };
        drop(tx);
        sent
    };
    // Dropping the producer on cancel closes the channel, which ends the consumer.
    let produced = tokio::select! {
        sent = producer => sent,
        () = wait_for_cancel(&cancel) => Err(AppError::new(CANCELLED)),
    };
    let consumed = consumer
        .await
        .map_err(|e| AppError::new(format!("Export writer crashed: {e}")))
        .and_then(|written| written);

    let outcome = if cancel.load(Ordering::Relaxed) {
        Err(AppError::new(CANCELLED))
    } else {
        // A writer failure (e.g. disk full) is the root cause of the producer's
        // "receiver closed" error, so report it first.
        consumed.and_then(|summary| produced.map(|_| summary))
    };
    let finished = outcome.and_then(|summary| {
        std::fs::rename(&part, path)
            .map(|()| summary)
            .map_err(io_err)
    });
    if finished.is_err() {
        remove_part_file(&part);
    }
    finished
}

/// Blocking side: drain the channel into the writer, reporting throttled progress.
fn consume(
    mut rx: mpsc::Receiver<StreamChunk>,
    mut writer: Box<dyn RecordWriter>,
    cancel: &AtomicBool,
    report: &(dyn Fn(ExportProgress) + Send + Sync),
) -> Result<WriteSummary, AppError> {
    let mut rows: u64 = 0;
    let mut last_report = Instant::now();
    while let Some(chunk) = rx.blocking_recv() {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::new(CANCELLED));
        }
        match chunk {
            StreamChunk::Columns(columns) => writer.columns(&columns)?,
            StreamChunk::Records(batch) => {
                writer.records(&batch)?;
                rows += batch.len() as u64;
            }
        }
        if last_report.elapsed() >= PROGRESS_INTERVAL {
            last_report = Instant::now();
            report(progress_rows(rows));
        }
    }
    let summary = writer.finish()?;
    report(progress_rows(summary.rows));
    Ok(summary)
}

/// Progress carrying only the row count; `run_export` fills in the table fields.
fn progress_rows(rows: u64) -> ExportProgress {
    ExportProgress {
        table_index: 0,
        table_count: 0,
        table: String::new(),
        rows,
    }
}

async fn wait_for_cancel(cancel: &AtomicBool) {
    let mut tick = tokio::time::interval(CANCEL_POLL_INTERVAL);
    while !cancel.load(Ordering::Relaxed) {
        tick.tick().await;
    }
}

fn part_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".part");
    PathBuf::from(name)
}

fn remove_part_file(part: &Path) {
    // Best effort: the export already failed and that error is what the user needs.
    if let Err(e) = std::fs::remove_file(part) {
        if e.kind() != std::io::ErrorKind::NotFound {
            eprintln!("[export] could not remove {}: {e}", part.display());
        }
    }
}

/// One table → `output` is the file. Several → `output` is a directory holding
/// `<table>.<ext>` files (names sanitized and de-duplicated).
fn target_paths(
    output: &Path,
    tables: &[String],
    options: &ExportOptions,
) -> Result<Vec<PathBuf>, AppError> {
    // A relative path would resolve against the app's working directory (`/` in a
    // packaged macOS app), not anywhere the user chose.
    if !output.is_absolute() {
        return Err(AppError::new(format!(
            "Output path must be absolute: {}",
            output.display()
        )));
    }
    match tables {
        [] => Err(AppError::new("Select at least one table to export")),
        [_] => {
            let parent = output.parent().filter(|p| !p.as_os_str().is_empty());
            if parent.is_some_and(|p| !p.is_dir()) {
                return Err(AppError::new(format!(
                    "Folder does not exist: {}",
                    output.display()
                )));
            }
            Ok(vec![output.to_path_buf()])
        }
        _ => {
            if !output.is_dir() {
                return Err(AppError::new(format!(
                    "Output folder does not exist: {}",
                    output.display()
                )));
            }
            let ext = options.format.extension();
            let mut used = HashSet::new();
            Ok(tables
                .iter()
                .map(|t| output.join(unique_file_name(&sanitize_file_stem(t), ext, &mut used)))
                .collect())
        }
    }
}

/// Keep table names usable as file names on every OS; blocks path traversal.
fn sanitize_file_stem(table: &str) -> String {
    let cleaned: String = table
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() {
        "table".to_string()
    } else if is_windows_reserved(trimmed) {
        format!("{trimmed}_")
    } else {
        trimmed.to_string()
    }
}

/// Device names Windows refuses as file names, with or without an extension.
fn is_windows_reserved(stem: &str) -> bool {
    const RESERVED: [&str; 4] = ["CON", "PRN", "AUX", "NUL"];
    let base = stem.split('.').next().unwrap_or(stem).to_ascii_uppercase();
    let is_numbered_port = (base.starts_with("COM") || base.starts_with("LPT"))
        && base.len() == 4
        && base.as_bytes()[3].is_ascii_digit();
    RESERVED.contains(&base.as_str()) || is_numbered_port
}

fn unique_file_name(stem: &str, ext: &str, used: &mut HashSet<String>) -> String {
    let mut candidate = format!("{stem}.{ext}");
    let mut n = 2;
    while !used.insert(candidate.to_lowercase()) {
        candidate = format!("{stem}_{n}.{ext}");
        n += 1;
    }
    candidate
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use crate::drivers::export_stream::{ChunkSender, RecordBatcher};
    use crate::export::ExportFormat;
    use crate::model::{
        ColumnInfo, IndexInfo, QueryResult, SchemaInfo, TableInfo, TableSchemaInfo,
    };
    use async_trait::async_trait;
    use serde_json::json;

    /// Driver double that streams `rows` integer rows, or fails midway.
    struct FakeDriver {
        rows: i64,
        fail_after: Option<i64>,
        stream_started: Option<Arc<tokio::sync::Notify>>,
    }

    #[async_trait]
    impl Driver for FakeDriver {
        async fn ping(&self) -> Result<(), AppError> {
            Ok(())
        }
        async fn list_databases(&self) -> Result<Vec<String>, AppError> {
            Ok(vec![])
        }
        async fn list_schemas(&self) -> Result<Vec<SchemaInfo>, AppError> {
            Ok(vec![])
        }
        async fn list_tables(&self) -> Result<Vec<TableInfo>, AppError> {
            Ok(vec![])
        }
        async fn describe_table(&self, _t: &str) -> Result<Vec<ColumnInfo>, AppError> {
            Ok(vec![])
        }
        async fn describe_schema(&self) -> Result<Vec<TableSchemaInfo>, AppError> {
            Ok(vec![])
        }
        async fn get_refactor_preview(
            &self,
            _t: &str,
            _o: Option<&str>,
            _n: &str,
        ) -> Result<crate::model::RefactorPreview, AppError> {
            Err(AppError::new("unused"))
        }
        async fn list_indexes(&self, _t: &str) -> Result<Vec<IndexInfo>, AppError> {
            Ok(vec![])
        }
        async fn count_rows(&self, _t: &str) -> Result<u64, AppError> {
            Ok(0)
        }
        async fn run_query(&self, _s: &str) -> Result<QueryResult, AppError> {
            Err(AppError::new("unused"))
        }
        async fn stream_table(
            &self,
            _namespace: Option<&str>,
            _table: &str,
            batch_size: usize,
            tx: &ChunkSender,
        ) -> Result<u64, AppError> {
            let mut batcher = RecordBatcher::new(tx, batch_size);
            batcher.send_columns(vec![Arc::from("id")]).await?;
            if let Some(started) = &self.stream_started {
                started.notify_one();
                std::future::pending::<()>().await;
            }
            for n in 0..self.rows {
                if self.fail_after == Some(n) {
                    return Err(AppError::new("connection lost"));
                }
                batcher.push(vec![(Arc::from("id"), json!(n))]).await?;
            }
            batcher.finish().await
        }
    }

    fn csv_options() -> ExportOptions {
        ExportOptions {
            format: ExportFormat::Csv,
            delimiter: ',',
            include_header: true,
            utf8_bom: false,
        }
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ed-export-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn no_progress() -> ProgressFn {
        Arc::new(|_| {})
    }

    async fn run(
        driver: FakeDriver,
        tables: &[&str],
        output: PathBuf,
    ) -> Result<ExportSummary, AppError> {
        run_export(
            Arc::new(driver),
            ExportRequest {
                namespace: None,
                tables: tables.iter().map(|t| t.to_string()).collect(),
                options: csv_options(),
                output_path: output,
            },
            Arc::new(AtomicBool::new(false)),
            no_progress(),
        )
        .await
    }

    #[tokio::test]
    async fn exports_all_rows_beyond_legacy_caps() {
        let dir = temp_dir("all-rows");
        let path = dir.join("big.csv");

        let summary = run(
            FakeDriver {
                rows: 12_345,
                fail_after: None,
                stream_started: None,
            },
            &["big"],
            path.clone(),
        )
        .await
        .unwrap();

        let content = std::fs::read_to_string(&path).unwrap();
        assert_eq!(summary.rows, 12_345);
        assert_eq!(content.lines().count(), 12_346);
        assert!(!part_path(&path).exists());
    }

    #[tokio::test]
    async fn sql_format_fails_cleanly_for_engine_without_renderer() {
        let dir = temp_dir("sql-unsupported");
        let path = dir.join("t.sql");

        let err = run_export(
            Arc::new(FakeDriver {
                rows: 10,
                fail_after: None,
                stream_started: None,
            }),
            ExportRequest {
                namespace: None,
                tables: vec!["t".to_string()],
                options: ExportOptions {
                    format: ExportFormat::Sql,
                    ..csv_options()
                },
                output_path: path.clone(),
            },
            Arc::new(AtomicBool::new(false)),
            no_progress(),
        )
        .await
        .unwrap_err();

        assert!(err.0.contains("not supported"));
        assert!(!path.exists());
        assert!(!part_path(&path).exists());
    }

    #[tokio::test]
    async fn failed_export_leaves_no_file_behind() {
        let dir = temp_dir("fail");
        let path = dir.join("t.csv");

        let err = run(
            FakeDriver {
                rows: 5_000,
                fail_after: Some(2_500),
                stream_started: None,
            },
            &["t"],
            path.clone(),
        )
        .await
        .unwrap_err();

        assert!(err.0.contains("connection lost"));
        assert!(!path.exists());
        assert!(!part_path(&path).exists());
    }

    #[tokio::test]
    async fn cancelled_export_stops_and_cleans_up() {
        let dir = temp_dir("cancel");
        let path = dir.join("t.csv");
        let cancel = Arc::new(AtomicBool::new(true));

        let err = run_export(
            Arc::new(FakeDriver {
                rows: 10,
                fail_after: None,
                stream_started: None,
            }),
            ExportRequest {
                namespace: None,
                tables: vec!["t".into()],
                options: csv_options(),
                output_path: path.clone(),
            },
            cancel,
            no_progress(),
        )
        .await
        .unwrap_err();

        assert_eq!(err.0, CANCELLED);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn cancellation_after_table_starts_preserves_cancelled_status_and_cleans_up() {
        let dir = temp_dir("cancel-in-progress");
        let path = dir.join("t.csv");
        let cancel = Arc::new(AtomicBool::new(false));
        let started = Arc::new(tokio::sync::Notify::new());
        let task = tokio::spawn(run_export(
            Arc::new(FakeDriver {
                rows: 10,
                fail_after: None,
                stream_started: Some(Arc::clone(&started)),
            }),
            ExportRequest {
                namespace: None,
                tables: vec!["t".into()],
                options: csv_options(),
                output_path: path.clone(),
            },
            Arc::clone(&cancel),
            no_progress(),
        ));
        tokio::time::timeout(Duration::from_secs(5), started.notified())
            .await
            .expect("producer did not start");
        assert!(part_path(&path).exists());
        cancel.store(true, Ordering::Relaxed);
        let err = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("cancelled export did not finish")
            .expect("export task panicked")
            .unwrap_err();

        assert_eq!(err.0, CANCELLED);
        assert!(!path.exists());
        assert!(!part_path(&path).exists());
    }

    #[tokio::test]
    async fn multiple_tables_go_to_separate_files_in_folder() {
        let dir = temp_dir("multi");

        let summary = run(
            FakeDriver {
                rows: 3,
                fail_after: None,
                stream_started: None,
            },
            &["users", "orders"],
            dir.clone(),
        )
        .await
        .unwrap();

        assert_eq!(summary.tables, 2);
        assert_eq!(summary.rows, 6);
        assert!(dir.join("users.csv").exists());
        assert!(dir.join("orders.csv").exists());
    }

    /// Live check of the Postgres streaming path (schema-qualified, beyond the old
    /// 5000-row cap, quoted names, empty table header). Run with:
    /// `ED_TEST_PG_URL=postgres://... cargo test --lib pg_export_live -- --ignored`
    #[tokio::test]
    #[ignore = "needs a live PostgreSQL (ED_TEST_PG_URL)"]
    async fn pg_export_live_streams_every_row() {
        use crate::drivers::postgres::PostgresDriver;

        let url = std::env::var("ED_TEST_PG_URL").expect("ED_TEST_PG_URL");
        let pool = sqlx::PgPool::connect(&url).await.unwrap();
        sqlx::raw_sql(
            r#"DROP SCHEMA IF EXISTS exp_src CASCADE; CREATE SCHEMA exp_src;
             CREATE TABLE exp_src."we""ird" (id int, note text, data jsonb);
             INSERT INTO exp_src."we""ird"
               SELECT g, 'dòng ' || g || E'\nline2, "q"', jsonb_build_object('g', g)
               FROM generate_series(1, 6000) g;
             CREATE TABLE exp_src.empty (a int, b text);"#,
        )
        .execute(&pool)
        .await
        .unwrap();
        let driver = PostgresDriver {
            pool,
            schema: std::sync::RwLock::new("public".into()),
            type_cache: std::sync::RwLock::new(Default::default()),
        };
        let dir = temp_dir("pg-live");

        let summary = run_export(
            Arc::new(driver),
            ExportRequest {
                namespace: Some("exp_src".into()),
                tables: vec!["we\"ird".into(), "empty".into()],
                options: csv_options(),
                output_path: dir.clone(),
            },
            Arc::new(AtomicBool::new(false)),
            no_progress(),
        )
        .await
        .unwrap();

        assert_eq!(summary.rows, 6000);
        let mut reader = csv::Reader::from_path(dir.join("we_ird.csv")).unwrap();
        let records: Vec<csv::StringRecord> = reader.records().map(Result::unwrap).collect();
        assert_eq!(records.len(), 6000);
        assert_eq!(&records[0][1], "dòng 1\nline2, \"q\"");
        assert_eq!(
            std::fs::read_to_string(dir.join("empty.csv")).unwrap(),
            "a,b\n"
        );
    }

    #[test]
    fn multiple_tables_require_existing_folder() {
        let missing = std::env::temp_dir().join(format!("ed-missing-{}", uuid::Uuid::new_v4()));

        let err = target_paths(&missing, &["a".into(), "b".into()], &csv_options()).unwrap_err();

        assert!(err.0.contains("does not exist"));
    }

    #[test]
    fn relative_output_path_is_rejected() {
        let err = target_paths(Path::new("out.csv"), &["a".into()], &csv_options()).unwrap_err();

        assert!(err.0.contains("absolute"));
    }

    #[tokio::test]
    async fn failed_rename_leaves_no_part_file_behind() {
        // Renaming a file onto an existing non-empty directory fails on every OS.
        let path = temp_dir("rename");
        std::fs::write(path.join("keep.txt"), "x").unwrap();

        let err = export_table(
            Arc::new(FakeDriver {
                rows: 3,
                fail_after: None,
                stream_started: None,
            }),
            None,
            "t",
            &path,
            &csv_options(),
            Arc::new(AtomicBool::new(false)),
            no_progress(),
        )
        .await
        .unwrap_err();

        assert!(err.0.contains("Failed to write export file"));
        assert!(!part_path(&path).exists());
    }

    #[test]
    fn sanitizes_table_names_and_blocks_traversal() {
        assert_eq!(sanitize_file_stem("../../etc/passwd"), "_.._etc_passwd");
        assert_eq!(sanitize_file_stem("a:b*c?"), "a_b_c_");
        assert_eq!(sanitize_file_stem(".."), "table");
        assert_eq!(sanitize_file_stem("aux"), "aux_");
        assert_eq!(sanitize_file_stem("Com1"), "Com1_");
        assert_eq!(sanitize_file_stem("console"), "console");
    }

    #[test]
    fn deduplicates_colliding_file_names() {
        let mut used = HashSet::new();

        let names: Vec<String> = ["a/b", "a_b", "A_B"]
            .iter()
            .map(|t| unique_file_name(&sanitize_file_stem(t), "csv", &mut used))
            .collect();

        assert_eq!(names, vec!["a_b.csv", "a_b_2.csv", "A_B_3.csv"]);
    }
}
