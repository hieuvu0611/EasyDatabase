//! RFC 4180 CSV output via the `csv` crate (quotes, embedded newlines and
//! delimiters are escaped, never stripped).

use std::borrow::Cow;
use std::collections::HashMap;
use std::io::Write;
use std::sync::Arc;

use serde_json::Value;

use super::{io_err, ExportOptions, RecordWriter, WriteSummary};
use crate::drivers::export_stream::Record;
use crate::error::AppError;

const UTF8_BOM: &[u8] = b"\xEF\xBB\xBF";

pub struct CsvRecordWriter<W: Write> {
    out: csv::Writer<W>,
    include_header: bool,
    header_written: bool,
    columns: Option<Vec<Arc<str>>>,
    index: HashMap<Arc<str>, usize>,
    summary: WriteSummary,
}

impl<W: Write> CsvRecordWriter<W> {
    pub fn new(mut out: W, options: &ExportOptions) -> Result<Self, AppError> {
        if options.utf8_bom {
            out.write_all(UTF8_BOM).map_err(io_err)?;
        }
        // `validate` guarantees an ASCII delimiter, so the cast is lossless.
        let delimiter = options.delimiter as u8;
        Ok(Self {
            out: csv::WriterBuilder::new()
                .delimiter(delimiter)
                .from_writer(out),
            include_header: options.include_header,
            header_written: false,
            columns: None,
            index: HashMap::new(),
            summary: WriteSummary::default(),
        })
    }

    fn set_columns(&mut self, columns: Vec<Arc<str>>) {
        self.index = columns
            .iter()
            .enumerate()
            .map(|(i, c)| (c.clone(), i))
            .collect();
        self.columns = Some(columns);
    }

    fn write_header_once(&mut self) -> Result<(), AppError> {
        if self.header_written || !self.include_header {
            return Ok(());
        }
        if let Some(columns) = &self.columns {
            self.out
                .write_record(columns.iter().map(|c| c.as_bytes()))
                .map_err(csv_err)?;
            self.header_written = true;
        }
        Ok(())
    }

    fn write_record(&mut self, columns: &[Arc<str>], record: &Record) -> Result<(), AppError> {
        let is_aligned =
            record.len() == columns.len() && record.iter().zip(columns).all(|((k, _), c)| k == c);
        if is_aligned {
            return self.write_cells(record.iter().map(|(_, v)| Some(v)));
        }

        let mut cells: Vec<Option<&Value>> = vec![None; columns.len()];
        for (key, value) in record {
            match self.index.get(key) {
                Some(&i) => cells[i] = Some(value),
                None => self.summary.dropped_fields += 1,
            }
        }
        self.write_cells(cells.into_iter())
    }

    fn write_cells<'v>(
        &mut self,
        cells: impl Iterator<Item = Option<&'v Value>>,
    ) -> Result<(), AppError> {
        for cell in cells {
            let text = cell.map_or(Cow::Borrowed(""), cell_text);
            self.out.write_field(text.as_bytes()).map_err(csv_err)?;
        }
        self.out.write_record(None::<&[u8]>).map_err(csv_err)
    }
}

impl<W: Write + Send> RecordWriter for CsvRecordWriter<W> {
    fn columns(&mut self, columns: &[Arc<str>]) -> Result<(), AppError> {
        if self.columns.is_none() {
            self.set_columns(columns.to_vec());
        }
        Ok(())
    }

    fn records(&mut self, batch: &[Record]) -> Result<(), AppError> {
        if self.columns.is_none() {
            self.set_columns(infer_columns(batch));
        }
        self.write_header_once()?;
        let columns = self.columns.clone().unwrap_or_default();
        for record in batch {
            self.write_record(&columns, record)?;
        }
        self.summary.rows += batch.len() as u64;
        Ok(())
    }

    fn finish(mut self: Box<Self>) -> Result<WriteSummary, AppError> {
        // Empty table: still emit the header when the columns are known.
        self.write_header_once()?;
        self.out.flush().map_err(io_err)?;
        let mut inner = self
            .out
            .into_inner()
            .map_err(|e| io_err(std::io::Error::other(e.to_string())))?;
        inner.flush().map_err(io_err)?;
        Ok(self.summary)
    }
}

/// Union of keys across the batch, in first-seen order (schemaless sources).
fn infer_columns(batch: &[Record]) -> Vec<Arc<str>> {
    let mut seen: HashMap<&str, ()> = HashMap::new();
    let mut columns = Vec::new();
    for (key, _) in batch.iter().flatten() {
        if seen.insert(key, ()).is_none() {
            columns.push(key.clone());
        }
    }
    columns
}

fn cell_text(value: &Value) -> Cow<'_, str> {
    match value {
        Value::Null => Cow::Borrowed(""),
        Value::String(s) => Cow::Borrowed(s),
        Value::Bool(b) => Cow::Owned(b.to_string()),
        Value::Number(n) => Cow::Owned(n.to_string()),
        Value::Array(_) | Value::Object(_) => Cow::Owned(value.to_string()),
    }
}

fn csv_err(e: csv::Error) -> AppError {
    AppError::new(format!("Failed to write CSV: {e}"))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::export::test_util::SharedBuf;
    use crate::export::ExportFormat;
    use serde_json::json;

    fn options() -> ExportOptions {
        ExportOptions {
            format: ExportFormat::Csv,
            delimiter: ',',
            include_header: true,
            utf8_bom: false,
        }
    }

    fn cols(names: &[&str]) -> Vec<Arc<str>> {
        names.iter().map(|n| Arc::from(*n)).collect()
    }

    fn rec(pairs: &[(&str, Value)]) -> Record {
        pairs
            .iter()
            .map(|(k, v)| (Arc::from(*k), v.clone()))
            .collect()
    }

    /// Writes through a shared buffer so the output can be read after `finish`.
    fn write_csv(
        options: &ExportOptions,
        columns: Option<&[&str]>,
        batches: &[Vec<Record>],
    ) -> (String, WriteSummary) {
        let buf = SharedBuf::default();
        let mut writer: Box<dyn RecordWriter> =
            Box::new(CsvRecordWriter::new(buf.clone(), options).unwrap());
        if let Some(c) = columns {
            writer.columns(&cols(c)).unwrap();
        }
        for batch in batches {
            writer.records(batch).unwrap();
        }
        let summary = writer.finish().unwrap();
        (buf.text(), summary)
    }

    #[test]
    fn escapes_quotes_delimiters_and_keeps_newlines() {
        let batch = vec![rec(&[("id", json!(1)), ("note", json!("a, \"b\"\nline2"))])];

        let (out, summary) = write_csv(&options(), Some(&["id", "note"]), &[batch]);

        assert_eq!(out, "id,note\n1,\"a, \"\"b\"\"\nline2\"\n");
        assert_eq!(summary.rows, 1);
    }

    #[test]
    fn renders_null_bool_and_nested_json() {
        let batch = vec![rec(&[
            ("a", Value::Null),
            ("b", json!(true)),
            ("c", json!({"k": [1, 2]})),
        ])];

        let (out, _) = write_csv(&options(), Some(&["a", "b", "c"]), &[batch]);

        assert_eq!(out, "a,b,c\n,true,\"{\"\"k\"\":[1,2]}\"\n");
    }

    #[test]
    fn empty_table_still_writes_header() {
        let (out, summary) = write_csv(&options(), Some(&["id", "name"]), &[]);

        assert_eq!(out, "id,name\n");
        assert_eq!(summary.rows, 0);
    }

    #[test]
    fn header_can_be_disabled_and_delimiter_changed() {
        let opts = ExportOptions {
            delimiter: ';',
            include_header: false,
            ..options()
        };
        let batch = vec![rec(&[("a", json!(1)), ("b", json!("x;y"))])];

        let (out, _) = write_csv(&opts, Some(&["a", "b"]), &[batch]);

        assert_eq!(out, "1;\"x;y\"\n");
    }

    #[test]
    fn bom_prefix_is_written_for_excel() {
        let opts = ExportOptions {
            utf8_bom: true,
            ..options()
        };

        let (out, _) = write_csv(&opts, Some(&["tên"]), &[]);

        assert_eq!(out, "\u{feff}tên\n");
    }

    #[test]
    fn schemaless_records_infer_columns_and_count_dropped_fields() {
        let first = vec![
            rec(&[("_id", json!("1")), ("name", json!("a"))]),
            rec(&[("_id", json!("2")), ("age", json!(3))]),
        ];
        let later = vec![rec(&[("name", json!("c")), ("extra", json!(true))])];

        let (out, summary) = write_csv(&options(), None, &[first, later]);

        assert_eq!(out, "_id,name,age\n1,a,\n2,,3\n,c,\n");
        assert_eq!(summary.rows, 3);
        assert_eq!(summary.dropped_fields, 1);
    }
}
