//! JSON array / JSON Lines output. Records are written in column order and
//! streamed one at a time, so the file never has to fit in memory.

use std::io::Write;
use std::sync::Arc;

use serde::ser::{Serialize, SerializeMap, Serializer};

use super::{io_err, RecordWriter, WriteSummary};
use crate::drivers::export_stream::Record;
use crate::error::AppError;

pub struct JsonRecordWriter<W: Write> {
    out: W,
    is_lines: bool,
    summary: WriteSummary,
}

impl<W: Write> JsonRecordWriter<W> {
    pub fn new(out: W, is_lines: bool) -> Self {
        Self {
            out,
            is_lines,
            summary: WriteSummary::default(),
        }
    }

    fn write_one(&mut self, record: &Record) -> Result<(), AppError> {
        let separator: &[u8] = match (self.is_lines, self.summary.rows) {
            (true, _) => b"",
            (false, 0) => b"[\n",
            (false, _) => b",\n",
        };
        self.out.write_all(separator).map_err(io_err)?;
        serde_json::to_writer(&mut self.out, &OrderedRecord(record))
            .map_err(|e| AppError::new(format!("Failed to write JSON: {e}")))?;
        if self.is_lines {
            self.out.write_all(b"\n").map_err(io_err)?;
        }
        self.summary.rows += 1;
        Ok(())
    }
}

impl<W: Write + Send> RecordWriter for JsonRecordWriter<W> {
    fn columns(&mut self, _columns: &[Arc<str>]) -> Result<(), AppError> {
        Ok(())
    }

    fn records(&mut self, batch: &[Record]) -> Result<(), AppError> {
        batch.iter().try_for_each(|record| self.write_one(record))
    }

    fn finish(mut self: Box<Self>) -> Result<WriteSummary, AppError> {
        let closing: &[u8] = match (self.is_lines, self.summary.rows) {
            (true, _) => b"",
            (false, 0) => b"[]\n",
            (false, _) => b"\n]\n",
        };
        self.out.write_all(closing).map_err(io_err)?;
        self.out.flush().map_err(io_err)?;
        Ok(self.summary)
    }
}

/// Serializes a record as an object, preserving column order.
struct OrderedRecord<'a>(&'a Record);

impl Serialize for OrderedRecord<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for (key, value) in self.0 {
            map.serialize_entry(key.as_ref(), value)?;
        }
        map.end()
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::export::test_util::SharedBuf;
    use serde_json::{json, Value};

    fn rec(pairs: &[(&str, Value)]) -> Record {
        pairs
            .iter()
            .map(|(k, v)| (Arc::from(*k), v.clone()))
            .collect()
    }

    fn write_json(is_lines: bool, batches: &[Vec<Record>]) -> String {
        let buf = SharedBuf::default();
        let mut writer: Box<dyn RecordWriter> =
            Box::new(JsonRecordWriter::new(buf.clone(), is_lines));
        for batch in batches {
            writer.records(batch).unwrap();
        }
        writer.finish().unwrap();
        buf.text()
    }

    #[test]
    fn json_array_preserves_column_order_and_parses_back() {
        let batch = vec![
            rec(&[("z", json!(1)), ("a", json!("x\"y"))]),
            rec(&[("z", Value::Null), ("a", json!({"n": [1]}))]),
        ];

        let out = write_json(false, &[batch]);

        assert!(out.starts_with("[\n{\"z\":1,\"a\":\"x\\\"y\"},\n"));
        let parsed: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(parsed[1]["a"]["n"][0], json!(1));
    }

    #[test]
    fn empty_json_array_is_valid() {
        let out = write_json(false, &[]);

        assert_eq!(out, "[]\n");
    }

    #[test]
    fn json_lines_writes_one_object_per_line() {
        let batch = vec![rec(&[("id", json!(1))]), rec(&[("id", json!(2))])];

        let out = write_json(true, &[batch]);

        assert_eq!(out, "{\"id\":1}\n{\"id\":2}\n");
    }
}
