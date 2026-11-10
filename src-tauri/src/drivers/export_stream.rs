//! Streaming primitives for `Driver::stream_table` (table export).
//!
//! Drivers push rows through a bounded channel so memory stays flat no matter how
//! large the table is; the bound gives backpressure against a slow file writer.

use std::sync::Arc;

use serde_json::Value;
use tokio::sync::mpsc;

use crate::error::AppError;

/// One row as ordered `(column, value)` pairs. Column names are `Arc<str>` so SQL
/// drivers share one allocation per column across every row.
pub type Record = Vec<(Arc<str>, Value)>;

/// What a driver sends while streaming a table.
#[derive(Debug)]
pub enum StreamChunk {
    /// The full column list, sent first by fixed-schema engines (SQL). Lets writers
    /// emit a header even for an empty table. Schemaless engines never send it.
    Columns(Vec<Arc<str>>),
    Records(Vec<Record>),
}

pub type ChunkSender = mpsc::Sender<StreamChunk>;

/// Engine-specific SQL literal and DDL rendering for export and schema sync.
pub trait SqlRenderer: Send + Sync {
    fn quote_ident(&self, name: &str) -> String;
    /// Table reference for this dialect. Engines whose namespace is a schema qualify with it;
    /// the default quotes the bare name and relies on the connection's current namespace.
    fn qualified_table(&self, _namespace: Option<&str>, table: &str) -> String {
        self.quote_ident(table)
    }
    /// Render one JSON cell as a SQL literal. Must be total (never panics).
    fn literal(&self, value: &Value) -> String;
    /// Literal for a value emitted by a driver's SQL transfer stream.
    fn transfer_literal(&self, value: &Value) -> String {
        self.literal(value)
    }
    /// Render statement to drop a foreign key constraint on `table`.
    fn drop_foreign_key_sql(&self, table: &str, fk: &str) -> String {
        format!(
            "ALTER TABLE {} DROP CONSTRAINT {};\n\n",
            self.quote_ident(table),
            self.quote_ident(fk)
        )
    }
    /// Render statement to drop a secondary index on `table`.
    fn drop_index_sql(&self, _table: &str, index: &str) -> String {
        format!("DROP INDEX IF EXISTS {};\n\n", self.quote_ident(index))
    }
    /// Render `ALTER TABLE` sub-clauses for a modified column.
    fn alter_column_clauses(
        &self,
        col_name: &str,
        dtype: &str,
        new_nullable: bool,
        type_changed: bool,
        null_changed: bool,
    ) -> Vec<String> {
        let mut clauses = Vec::new();
        let quoted_col = self.quote_ident(col_name);
        if type_changed {
            clauses.push(format!("ALTER COLUMN {quoted_col} TYPE {dtype}"));
        }
        if null_changed {
            if new_nullable {
                clauses.push(format!("ALTER COLUMN {quoted_col} DROP NOT NULL"));
            } else {
                clauses.push(format!("ALTER COLUMN {quoted_col} SET NOT NULL"));
            }
        }
        clauses
    }
}

/// Error returned when the receiving side hung up (export cancelled or writer failed).
pub const RECEIVER_CLOSED: &str = "Export stopped: writer is no longer receiving rows";

/// Buffers records and flushes them to the channel in batches.
pub struct RecordBatcher<'a> {
    tx: &'a ChunkSender,
    buf: Vec<Record>,
    batch_size: usize,
    sent: u64,
}

impl<'a> RecordBatcher<'a> {
    pub fn new(tx: &'a ChunkSender, batch_size: usize) -> Self {
        let batch_size = batch_size.max(1);
        Self {
            tx,
            buf: Vec::with_capacity(batch_size),
            batch_size,
            sent: 0,
        }
    }

    pub async fn send_columns(&self, columns: Vec<Arc<str>>) -> Result<(), AppError> {
        send(self.tx, StreamChunk::Columns(columns)).await
    }

    pub async fn push(&mut self, record: Record) -> Result<(), AppError> {
        self.buf.push(record);
        if self.buf.len() >= self.batch_size {
            self.flush().await?;
        }
        Ok(())
    }

    /// Flush the remainder and return the total number of records sent.
    pub async fn finish(mut self) -> Result<u64, AppError> {
        self.flush().await?;
        Ok(self.sent)
    }

    async fn flush(&mut self) -> Result<(), AppError> {
        if self.buf.is_empty() {
            return Ok(());
        }
        let batch = std::mem::replace(&mut self.buf, Vec::with_capacity(self.batch_size));
        self.sent += batch.len() as u64;
        send(self.tx, StreamChunk::Records(batch)).await
    }
}

async fn send(tx: &ChunkSender, chunk: StreamChunk) -> Result<(), AppError> {
    tx.send(chunk)
        .await
        .map_err(|_| AppError::new(RECEIVER_CLOSED))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn record(n: i64) -> Record {
        vec![(Arc::from("id"), Value::from(n))]
    }

    #[tokio::test]
    async fn batcher_flushes_full_batches_and_remainder() {
        let (tx, mut rx) = mpsc::channel(8);
        let mut batcher = RecordBatcher::new(&tx, 2);

        for n in 0..5 {
            batcher.push(record(n)).await.unwrap();
        }
        let sent = batcher.finish().await.unwrap();
        drop(tx);

        let mut sizes = Vec::new();
        while let Some(chunk) = rx.recv().await {
            if let StreamChunk::Records(batch) = chunk {
                sizes.push(batch.len());
            }
        }
        assert_eq!(sent, 5);
        assert_eq!(sizes, vec![2, 2, 1]);
    }

    #[tokio::test]
    async fn batcher_errors_when_receiver_dropped() {
        let (tx, rx) = mpsc::channel(1);
        drop(rx);
        let mut batcher = RecordBatcher::new(&tx, 1);

        let err = batcher.push(record(1)).await.unwrap_err();

        assert_eq!(err.0, RECEIVER_CLOSED);
    }
}
