//! Engine-agnostic table export: drivers stream records (`Driver::stream_table`),
//! writers here turn them into files. Nothing in this module branches on engine type.

mod csv_writer;
pub mod job;
mod json_writer;
mod sql_writer;

use std::io::Write;
use std::sync::Arc;

use serde::Deserialize;

use crate::drivers::export_stream::{Record, SqlRenderer};
use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Csv,
    /// A single JSON array of objects.
    Json,
    /// JSON Lines: one object per line.
    Jsonl,
    /// Multi-row INSERT statements (SQL engines only).
    Sql,
}

impl ExportFormat {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Csv => "csv",
            Self::Json => "json",
            Self::Jsonl => "jsonl",
            Self::Sql => "sql",
        }
    }
}

const ALLOWED_DELIMITERS: [char; 4] = [',', ';', '\t', '|'];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    pub format: ExportFormat,
    /// CSV only. One of `,` `;` `\t` `|`.
    #[serde(default = "default_delimiter")]
    pub delimiter: char,
    /// CSV only.
    #[serde(default = "default_true")]
    pub include_header: bool,
    /// CSV only. Prefix a UTF-8 BOM so Excel detects the encoding (Vietnamese text).
    #[serde(default)]
    pub utf8_bom: bool,
}

fn default_delimiter() -> char {
    ','
}

fn default_true() -> bool {
    true
}

impl ExportOptions {
    pub fn validate(&self) -> Result<(), AppError> {
        if !ALLOWED_DELIMITERS.contains(&self.delimiter) {
            return Err(AppError::new(format!(
                "Unsupported CSV delimiter {:?}",
                self.delimiter
            )));
        }
        Ok(())
    }
}

/// Totals reported by a writer once a table is fully written.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct WriteSummary {
    pub rows: u64,
    /// CSV only: document fields with no matching column (schemaless sources whose
    /// later documents introduce keys not seen in the first batch).
    pub dropped_fields: u64,
}

/// Sink for streamed records. Runs on a blocking thread; implementations write
/// synchronously to a buffered file.
pub trait RecordWriter: Send {
    /// Authoritative column list (fixed-schema sources only, before any records).
    fn columns(&mut self, columns: &[Arc<str>]) -> Result<(), AppError>;
    fn records(&mut self, batch: &[Record]) -> Result<(), AppError>;
    /// Flush everything; errors here (e.g. disk full) must fail the export.
    fn finish(self: Box<Self>) -> Result<WriteSummary, AppError>;
}

pub fn new_writer<W: Write + Send + 'static>(
    options: &ExportOptions,
    table: &str,
    sql_renderer: Option<Arc<dyn SqlRenderer>>,
    out: W,
) -> Result<Box<dyn RecordWriter>, AppError> {
    options.validate()?;
    Ok(match options.format {
        ExportFormat::Csv => Box::new(csv_writer::CsvRecordWriter::new(out, options)?),
        ExportFormat::Json => Box::new(json_writer::JsonRecordWriter::new(out, false)),
        ExportFormat::Jsonl => Box::new(json_writer::JsonRecordWriter::new(out, true)),
        ExportFormat::Sql => {
            let renderer = sql_renderer
                .ok_or_else(|| AppError::new("SQL export is not supported for this engine"))?;
            Box::new(sql_writer::SqlRecordWriter::new(out, table, renderer))
        }
    })
}

pub(crate) fn io_err(e: std::io::Error) -> AppError {
    AppError::new(format!("Failed to write export file: {e}"))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
pub(crate) mod test_util {
    use std::io::Write;
    use std::sync::{Arc, Mutex};

    /// `Write` sink whose bytes stay readable after the writer is consumed.
    #[derive(Clone, Default)]
    pub struct SharedBuf(Arc<Mutex<Vec<u8>>>);

    impl SharedBuf {
        pub fn text(&self) -> String {
            String::from_utf8(self.0.lock().unwrap().clone()).unwrap()
        }
    }

    impl Write for SharedBuf {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(data);
            Ok(data.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
}
