//! SQL output: multi-row `INSERT` statements, streamed so the file never has to fit
//! in memory. Quoting is delegated to the driver's `SqlRenderer`.

use std::io::Write;
use std::sync::Arc;

use super::{io_err, RecordWriter, WriteSummary};
use crate::drivers::export_stream::{Record, SqlRenderer};
use crate::error::AppError;

pub const ROWS_PER_INSERT: u64 = 100;

pub struct SqlRecordWriter<W: Write> {
    out: W,
    renderer: Arc<dyn SqlRenderer>,
    /// Already quoted; unqualified so the file imports into any schema/database.
    table: String,
    summary: WriteSummary,
}

impl<W: Write> SqlRecordWriter<W> {
    pub fn new(out: W, table: &str, renderer: Arc<dyn SqlRenderer>) -> Self {
        Self {
            out,
            table: renderer.quote_ident(table),
            renderer,
            summary: WriteSummary::default(),
        }
    }

    fn statement_prefix(&self, record: &Record) -> String {
        let separator = if self.summary.rows == 0 { "" } else { ";\n" };
        let columns = record
            .iter()
            .map(|(name, _)| self.renderer.quote_ident(name))
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "{separator}INSERT INTO {} ({columns}) VALUES\n  ",
            self.table
        )
    }

    fn write_one(&mut self, record: &Record) -> Result<(), AppError> {
        let lead = if self.summary.rows % ROWS_PER_INSERT == 0 {
            self.statement_prefix(record)
        } else {
            ",\n  ".to_string()
        };
        let values = record
            .iter()
            .map(|(_, value)| self.renderer.transfer_literal(value))
            .collect::<Vec<_>>()
            .join(", ");
        write!(self.out, "{lead}({values})").map_err(io_err)?;
        self.summary.rows += 1;
        Ok(())
    }
}

impl<W: Write + Send> RecordWriter for SqlRecordWriter<W> {
    fn columns(&mut self, _columns: &[Arc<str>]) -> Result<(), AppError> {
        Ok(())
    }

    fn records(&mut self, batch: &[Record]) -> Result<(), AppError> {
        batch.iter().try_for_each(|record| self.write_one(record))
    }

    fn finish(mut self: Box<Self>) -> Result<WriteSummary, AppError> {
        if self.summary.rows > 0 {
            self.out.write_all(b";\n").map_err(io_err)?;
        }
        self.out.flush().map_err(io_err)?;
        Ok(self.summary)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::drivers::sql_render::PgRenderer;
    use crate::export::test_util::SharedBuf;
    use serde_json::{json, Value};

    fn rec(pairs: &[(&str, Value)]) -> Record {
        pairs
            .iter()
            .map(|(k, v)| (Arc::from(*k), v.clone()))
            .collect()
    }

    fn write_sql(table: &str, batches: &[Vec<Record>]) -> String {
        let buf = SharedBuf::default();
        let mut writer: Box<dyn RecordWriter> = Box::new(SqlRecordWriter::new(
            buf.clone(),
            table,
            Arc::new(PgRenderer),
        ));
        for batch in batches {
            writer.records(batch).unwrap();
        }
        writer.finish().unwrap();
        buf.text()
    }

    #[test]
    fn writes_multi_row_insert_per_batch() {
        let batch = vec![
            rec(&[("id", json!(1)), ("name", json!("a'b"))]),
            rec(&[("id", json!(2)), ("name", Value::Null)]),
        ];

        let out = write_sql("users", &[batch]);

        assert_eq!(
            out,
            "INSERT INTO \"users\" (\"id\", \"name\") VALUES\n  (1, 'a''b'),\n  (2, NULL);\n"
        );
    }

    #[test]
    fn splits_statements_every_rows_per_insert() {
        let batch: Vec<Record> = (0..=ROWS_PER_INSERT)
            .map(|n| rec(&[("id", json!(n))]))
            .collect();

        let out = write_sql("t", &[batch]);

        assert_eq!(out.matches("INSERT INTO").count(), 2);
        assert!(out.contains("(99);\nINSERT INTO \"t\" (\"id\") VALUES\n  (100);\n"));
    }

    #[test]
    fn empty_table_writes_empty_file() {
        assert_eq!(write_sql("t", &[]), "");
    }
}
