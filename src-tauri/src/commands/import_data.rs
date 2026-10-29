use crate::{drivers::Driver, error::AppError};
use serde::de::{self, DeserializeSeed, SeqAccess, Visitor};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::File,
    io::{BufRead, BufReader, Read},
    sync::Arc,
};
use tokio::sync::mpsc;

const BATCH_SIZE: usize = 1000;
const CHANNEL_CAPACITY: usize = 32;
type Row = Vec<Value>;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CsvNullMode {
    #[default]
    Preserve,
    Empty,
    LiteralNull,
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CsvOptions {
    pub infer_columns: Vec<String>,
    pub null_mode: CsvNullMode,
}

pub enum Format {
    Csv(CsvOptions),
    Json,
}

fn csv_value(raw: &str, null_mode: CsvNullMode, infer: bool) -> Value {
    if matches!(null_mode, CsvNullMode::Empty) && raw.is_empty()
        || matches!(null_mode, CsvNullMode::LiteralNull) && raw == "NULL"
    {
        return Value::Null;
    }
    if infer {
        if let Ok(value) = raw.parse::<i64>() {
            return value.into();
        }
        if let Ok(value) = raw.parse::<f64>() {
            if let Some(number) = serde_json::Number::from_f64(value) {
                return Value::Number(number);
            }
        }
        if let Ok(value) = raw.parse::<bool>() {
            return Value::Bool(value);
        }
    }
    Value::String(raw.to_owned())
}

fn sorted_mapping(mapping: HashMap<String, String>) -> Result<Vec<(String, String)>, AppError> {
    if mapping.is_empty()
        || mapping
            .iter()
            .any(|(target, source)| target.is_empty() || source.is_empty())
    {
        return Err(AppError::new(
            "Import requires at least one non-empty column mapping",
        ));
    }
    let mut entries: Vec<_> = mapping.into_iter().collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(entries)
}

fn read_csv<R: Read>(
    reader: R,
    mapping: &[(String, String)],
    options: CsvOptions,
    mut emit: impl FnMut(Row) -> Result<(), String>,
) -> Result<(), String> {
    let mut reader = csv::Reader::from_reader(reader);
    let headers = reader
        .headers()
        .map_err(|e| format!("Failed to read CSV header: {e}"))?
        .clone();
    let indices: Vec<usize> = mapping
        .iter()
        .map(|(_, source)| {
            let matches: Vec<_> = headers
                .iter()
                .enumerate()
                .filter(|(_, header)| *header == source)
                .map(|(i, _)| i)
                .collect();
            match matches.as_slice() {
                [index] => Ok(*index),
                [] => Err(format!("CSV column '{source}' was not found")),
                _ => Err(format!("CSV column '{source}' is duplicated")),
            }
        })
        .collect::<Result<_, _>>()?;
    for record in reader.records() {
        let record = record.map_err(|e| format!("Failed to read CSV row: {e}"))?;
        let row = indices
            .iter()
            .zip(mapping)
            .map(|(&index, (target, _))| {
                record
                    .get(index)
                    .map(|v| {
                        csv_value(v, options.null_mode, options.infer_columns.contains(target))
                    })
                    .ok_or_else(|| format!("CSV row is missing column at position {}", index + 1))
            })
            .collect::<Result<_, _>>()?;
        emit(row)?;
    }
    Ok(())
}

struct ArraySeed<'a, F>(&'a mut F);
struct ArrayVisitor<'a, F>(&'a mut F);
impl<'de, F: FnMut(Value) -> Result<(), String>> DeserializeSeed<'de> for ArraySeed<'_, F> {
    type Value = ();
    fn deserialize<D: de::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_seq(ArrayVisitor(self.0))
    }
}
impl<'de, F: FnMut(Value) -> Result<(), String>> Visitor<'de> for ArrayVisitor<'_, F> {
    type Value = ();
    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("an array of JSON objects")
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut sequence: A) -> Result<(), A::Error> {
        while let Some(value) = sequence.next_element::<Value>()? {
            (self.0)(value).map_err(de::Error::custom)?;
        }
        Ok(())
    }
}
fn read_json<R: Read>(
    reader: R,
    mut emit: impl FnMut(Value) -> Result<(), String>,
) -> Result<(), String> {
    let mut reader = BufReader::new(reader);
    let first = loop {
        let buffer = reader
            .fill_buf()
            .map_err(|e| format!("Failed to read JSON: {e}"))?;
        if buffer.is_empty() {
            return Err("JSON input is empty".to_string());
        }
        let spaces = buffer
            .iter()
            .take_while(|b| b.is_ascii_whitespace())
            .count();
        if spaces < buffer.len() {
            let first = buffer[spaces];
            reader.consume(spaces);
            break first;
        }
        reader.consume(spaces);
    };
    let mut emit_object = |value: Value| {
        if !value.is_object() {
            return Err("JSON input must contain only objects".to_string());
        }
        emit(value)
    };
    if first == b'[' {
        let mut deserializer = serde_json::Deserializer::from_reader(reader);
        ArraySeed(&mut emit_object)
            .deserialize(&mut deserializer)
            .map_err(|e| format!("Invalid JSON array: {e}"))?;
        deserializer
            .end()
            .map_err(|e| format!("Invalid JSON after array: {e}"))?;
    } else {
        for item in serde_json::Deserializer::from_reader(reader).into_iter::<Value>() {
            emit_object(item.map_err(|e| format!("Invalid JSON: {e}"))?)?;
        }
    }
    Ok(())
}
fn partial_error(error: impl std::fmt::Display, committed: usize, failed_batch: bool) -> AppError {
    let batch_note = if failed_batch {
        " The failed batch may also be partially written."
    } else {
        ""
    };
    AppError::new(format!("Import failed: {error}. {committed} rows were confirmed in earlier batches.{batch_note} Check the destination before retrying."))
}

pub async fn import_file(
    driver: Arc<dyn Driver>,
    namespace: Option<String>,
    table: String,
    path: String,
    mapping: HashMap<String, String>,
    format: Format,
) -> Result<(), AppError> {
    let mapping = sorted_mapping(mapping)?;
    let columns: Vec<_> = mapping.iter().map(|(target, _)| target.clone()).collect();
    let (sender, receiver) = mpsc::channel::<Result<Row, String>>(CHANNEL_CAPACITY);
    let parser = tokio::task::spawn_blocking(move || {
        let result = (|| {
            let file = File::open(&path).map_err(|e| format!("Failed to open import file: {e}"))?;
            match format {
                Format::Csv(options) => read_csv(file, &mapping, options, |row| {
                    sender
                        .blocking_send(Ok(row))
                        .map_err(|_| "Import stopped".to_string())
                }),
                Format::Json => read_json(file, |object| {
                    let row = mapping
                        .iter()
                        .map(|(_, source)| object.get(source).cloned().unwrap_or(Value::Null))
                        .collect();
                    sender
                        .blocking_send(Ok(row))
                        .map_err(|_| "Import stopped".to_string())
                }),
            }
        })();
        if let Err(error) = result {
            let _ = sender.blocking_send(Err(error)); // A failed database write closes the receiver.
        }
    });
    consume_rows(receiver, parser, |rows| {
        let driver = Arc::clone(&driver);
        let namespace = namespace.clone();
        let table = table.clone();
        let columns = columns.clone();
        async move {
            driver
                .bulk_insert_in(namespace.as_deref(), &table, &columns, rows)
                .await
        }
    })
    .await
}

async fn consume_rows<F, Fut>(
    mut receiver: mpsc::Receiver<Result<Row, String>>,
    parser: tokio::task::JoinHandle<()>,
    mut insert: F,
) -> Result<(), AppError>
where
    F: FnMut(Vec<Row>) -> Fut,
    Fut: std::future::Future<Output = Result<(), AppError>>,
{
    let mut chunk = Vec::with_capacity(BATCH_SIZE);
    let mut committed = 0;
    while let Some(item) = receiver.recv().await {
        let row = item.map_err(|error| partial_error(error, committed, false))?;
        chunk.push(row);
        if chunk.len() == BATCH_SIZE {
            let rows = std::mem::take(&mut chunk);
            let count = rows.len();
            insert(rows)
                .await
                .map_err(|error| partial_error(error, committed, true))?;
            committed += count;
        }
    }
    parser.await.map_err(|error| {
        partial_error(
            format!("Import parser task failed: {error}"),
            committed,
            false,
        )
    })?;
    if !chunk.is_empty() {
        insert(chunk)
            .await
            .map_err(|error| partial_error(error, committed, true))?;
    }
    Ok(())
}

pub async fn json_keys(path: String) -> Result<Vec<String>, AppError> {
    let (sender, mut receiver) = mpsc::channel(1);
    let parser = tokio::task::spawn_blocking(move || {
        let result = File::open(path)
            .map_err(|e| format!("Failed to open JSON file: {e}"))
            .and_then(|file| {
                read_json(file, |value| {
                    sender
                        .blocking_send(Ok(value))
                        .map_err(|_| "Preview complete".to_string())
                })
            });
        if let Err(error) = result {
            let _ = sender.blocking_send(Err(error)); /* Preview may already be complete. */
        }
    });
    let first = receiver.recv().await;
    drop(receiver);
    parser
        .await
        .map_err(|e| AppError::new(format!("JSON preview task failed: {e}")))?;
    match first {
        Some(Ok(Value::Object(map))) => Ok(map.keys().cloned().collect()),
        Some(Err(error)) => Err(AppError::new(error)),
        Some(Ok(_)) => Err(AppError::new("JSON input must contain objects")),
        None => Ok(Vec::new()),
    }
}

pub fn json_keys_from_content(content: &str) -> Result<Vec<String>, AppError> {
    let mut keys = None;
    read_json(content.as_bytes(), |value| {
        if keys.is_none() {
            if let Value::Object(object) = value {
                keys = Some(object.keys().cloned().collect());
            }
        }
        Ok(())
    })
    .map_err(AppError::new)?;
    Ok(keys.unwrap_or_default())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn csv_preserves_strings_and_applies_only_selected_null_policy() {
        let mapping = vec![
            ("a".into(), "a".into()),
            ("b".into(), "b".into()),
            ("c".into(), "c".into()),
        ];
        let mut rows = Vec::new();
        read_csv(
            "a,b,c\n00123,NULL,\n".as_bytes(),
            &mapping,
            CsvOptions::default(),
            |row| {
                rows.push(row);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(rows, vec![vec![json!("00123"), json!("NULL"), json!("")]]);
        assert_eq!(
            csv_value("NULL", CsvNullMode::LiteralNull, false),
            Value::Null
        );
        assert_eq!(csv_value("", CsvNullMode::LiteralNull, false), json!(""));
        assert_eq!(csv_value("", CsvNullMode::Empty, false), Value::Null);
        assert_eq!(csv_value("00123", CsvNullMode::Preserve, true), json!(123));
        let mut typed_rows = Vec::new();
        read_csv(
            "a,b,c\n00123,00123,\n".as_bytes(),
            &mapping,
            CsvOptions {
                infer_columns: vec!["b".into()],
                ..CsvOptions::default()
            },
            |row| {
                typed_rows.push(row);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(typed_rows[0], vec![json!("00123"), json!(123), json!("")]);
    }
    #[test]
    fn csv_rejects_missing_and_ambiguous_headers() {
        for data in ["b\n1\n", "a,a\n1,2\n"] {
            assert!(read_csv(
                data.as_bytes(),
                &[("x".into(), "a".into())],
                CsvOptions::default(),
                |_| Ok(())
            )
            .is_err());
        }
    }
    #[test]
    fn json_streams_objects_and_rejects_invalid_input() {
        for input in ["  [ {\"a\":1}, {\"a\":2} ]  ", "{\"a\":1}\n{\"a\":2}\n"] {
            let mut seen = Vec::new();
            read_json(input.as_bytes(), |value| {
                seen.push(value);
                Ok(())
            })
            .unwrap();
            assert_eq!(seen, vec![json!({"a":1}), json!({"a":2})]);
        }
        for input in ["[{}, 1]", "[{},]", "[{}] trailing", "{}\nnot-json"] {
            assert!(read_json(input.as_bytes(), |_| Ok(())).is_err(), "{input}");
        }
    }
    #[test]
    fn json_emits_before_reading_a_large_array() {
        let data = format!(
            "[{{\"x\":1}},{}]",
            "{\"x\":2},".repeat(100_000) + "{\"x\":3}"
        );
        let mut seen = 0;
        let result = read_json(data.as_bytes(), |_| {
            seen += 1;
            Err("stop early".into())
        });
        assert!(result.is_err());
        assert_eq!(seen, 1);
    }
    #[test]
    fn reads_a_large_json_array_without_collecting_it() {
        struct RepeatedObjects {
            remaining: usize,
            current: std::io::Cursor<&'static [u8]>,
            started: bool,
            ended: bool,
        }
        impl Read for RepeatedObjects {
            fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
                loop {
                    let read = self.current.read(output)?;
                    if read != 0 {
                        return Ok(read);
                    }
                    self.current = if !self.started {
                        self.started = true;
                        std::io::Cursor::new(b"[")
                    } else if self.remaining > 0 {
                        self.remaining -= 1;
                        std::io::Cursor::new(if self.remaining == 0 {
                            b"{\"id\":1}"
                        } else {
                            b"{\"id\":1},"
                        })
                    } else if !self.ended {
                        self.ended = true;
                        std::io::Cursor::new(b"]")
                    } else {
                        return Ok(0);
                    };
                }
            }
        }
        let input = RepeatedObjects {
            remaining: 500_000,
            current: std::io::Cursor::new(b""),
            started: false,
            ended: false,
        };
        let mut count = 0;
        read_json(input, |_| {
            count += 1;
            Ok(())
        })
        .unwrap();
        assert_eq!(count, 500_000);
    }

    #[test]
    fn reads_a_large_json_file() {
        use std::io::Write;
        let path = std::env::temp_dir().join(format!("import-large-{}.json", uuid::Uuid::new_v4()));
        {
            let file = File::create(&path).unwrap();
            let mut writer = std::io::BufWriter::new(file);
            writer.write_all(b"[").unwrap();
            for index in 0..200_000 {
                if index > 0 {
                    writer.write_all(b",").unwrap();
                }
                writer
                    .write_all(b"{\"id\":1,\"text\":\"0123456789abcdef0123456789abcdef\"}")
                    .unwrap();
            }
            writer.write_all(b"]").unwrap();
            writer.flush().unwrap();
        }
        assert!(std::fs::metadata(&path).unwrap().len() > 10_000_000);
        let mut count = 0;
        read_json(File::open(&path).unwrap(), |_| {
            count += 1;
            Ok(())
        })
        .unwrap();
        assert_eq!(count, 200_000);
        std::fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    async fn failed_batch_reports_successful_earlier_batches() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let (sender, receiver) = mpsc::channel(CHANNEL_CAPACITY);
        let producer = tokio::spawn(async move {
            for _ in 0..2 * BATCH_SIZE {
                if sender.send(Ok(vec![json!(1)])).await.is_err() {
                    break;
                }
            }
        });
        let calls = Arc::new(AtomicUsize::new(0));
        let result = consume_rows(receiver, producer, |rows| {
            let calls = Arc::clone(&calls);
            async move {
                assert_eq!(rows.len(), BATCH_SIZE);
                if calls.fetch_add(1, Ordering::SeqCst) == 0 {
                    Ok(())
                } else {
                    Err(AppError::new("duplicate key"))
                }
            }
        })
        .await;
        let message = result.unwrap_err().to_string();
        assert!(message.contains("1000 rows"));
        assert!(message.contains("partially written"));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn malformed_input_reports_previous_commits_without_flushing_partial_batch() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let (sender, receiver) = mpsc::channel(CHANNEL_CAPACITY);
        let producer = tokio::spawn(async move {
            for _ in 0..BATCH_SIZE + 1 {
                sender.send(Ok(vec![json!(1)])).await.unwrap();
            }
            sender.send(Err("invalid JSON".into())).await.unwrap();
        });
        let calls = Arc::new(AtomicUsize::new(0));
        let result = consume_rows(receiver, producer, |_rows| {
            let calls = Arc::clone(&calls);
            async move {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }
        })
        .await;
        let message = result.unwrap_err().to_string();
        assert!(message.contains("1000 rows"));
        assert!(!message.contains("failed batch"));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }
    #[test]
    fn error_reports_confirmed_rows_and_uncertain_failed_batch() {
        let message = partial_error("duplicate", 1000, true).to_string();
        assert!(message.contains("1000 rows"));
        assert!(message.contains("partially written"));
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod live_tests;
