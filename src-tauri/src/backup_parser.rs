//! Streaming SQL/MQL statement splitter for logical backup files.
//!
//! Yields one statement at a time with cumulative `bytes_read` so multi-gigabyte
//! restores run in O(1 statement) memory instead of materializing `Vec<String>`.

use std::io::{self, BufRead};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedStatement {
    pub sql: String,
    pub bytes_read: u64,
}

pub struct BackupStatementReader<R: BufRead> {
    reader: R,
    line: String,
    line_pos: usize,
    line_start_offset: u64,
    bytes_read: u64,
    eof: bool,
    current: Vec<u8>,
    in_single_quote: bool,
    in_double_quote: bool,
    in_backtick: bool,
    in_block_comment: bool,
    dollar_quote_tag: Option<Vec<u8>>,
    dollar_quote_min_len: usize,
}

impl<R: BufRead> BackupStatementReader<R> {
    pub fn new(reader: R) -> Self {
        Self {
            reader,
            line: String::new(),
            line_pos: 0,
            line_start_offset: 0,
            bytes_read: 0,
            eof: false,
            current: Vec::new(),
            in_single_quote: false,
            in_double_quote: false,
            in_backtick: false,
            in_block_comment: false,
            dollar_quote_tag: None,
            dollar_quote_min_len: 0,
        }
    }

    #[cfg(test)]
    #[must_use]
    pub fn bytes_read(&self) -> u64 {
        self.bytes_read
    }

    /// Read and return the next non-empty statement, or `Ok(None)` at EOF.
    pub fn next_statement(&mut self) -> io::Result<Option<ParsedStatement>> {
        loop {
            if self.line_pos >= self.line.len() {
                if self.eof {
                    return Ok(take_current(&mut self.current, self.bytes_read));
                }
                self.line.clear();
                self.line_pos = 0;
                self.line_start_offset = self.bytes_read;
                let n = self.reader.read_line(&mut self.line)?;
                if n == 0 {
                    self.eof = true;
                    return Ok(take_current(&mut self.current, self.bytes_read));
                }
                self.bytes_read = self.bytes_read.saturating_add(n as u64);
            }

            let bytes = self.line.as_bytes();
            let len = bytes.len();
            let mut i = self.line_pos;

            while i < len {
                let b = bytes[i];

                if self.in_block_comment {
                    if b == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                        self.in_block_comment = false;
                        i += 2;
                        continue;
                    }
                    i += 1;
                    continue;
                }

                if self.in_single_quote {
                    self.current.push(b);
                    if b == b'\\' && i + 1 < len {
                        i += 1;
                        self.current.push(bytes[i]);
                    } else if b == b'\'' {
                        if i + 1 < len && bytes[i + 1] == b'\'' {
                            i += 1;
                            self.current.push(bytes[i]);
                        } else {
                            self.in_single_quote = false;
                        }
                    }
                    i += 1;
                    continue;
                }

                if self.in_double_quote {
                    self.current.push(b);
                    if b == b'\\' && i + 1 < len {
                        i += 1;
                        self.current.push(bytes[i]);
                    } else if b == b'"' {
                        if i + 1 < len && bytes[i + 1] == b'"' {
                            i += 1;
                            self.current.push(bytes[i]);
                        } else {
                            self.in_double_quote = false;
                        }
                    }
                    i += 1;
                    continue;
                }

                if self.in_backtick {
                    self.current.push(b);
                    if b == b'`' {
                        if i + 1 < len && bytes[i + 1] == b'`' {
                            i += 1;
                            self.current.push(bytes[i]);
                        } else {
                            self.in_backtick = false;
                        }
                    }
                    i += 1;
                    continue;
                }

                if let Some(ref tag) = self.dollar_quote_tag {
                    self.current.push(b);
                    if b == b'$'
                        && self.current.len() >= self.dollar_quote_min_len
                        && self.current.ends_with(tag)
                    {
                        self.dollar_quote_tag = None;
                    }
                    i += 1;
                    continue;
                }

                if (b == b'-' && i + 1 < len && bytes[i + 1] == b'-')
                    || (b == b'/' && i + 1 < len && bytes[i + 1] == b'/')
                {
                    while i < len && bytes[i] != b'\n' {
                        i += 1;
                    }
                    continue;
                }

                if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                    self.in_block_comment = true;
                    i += 2;
                    continue;
                }

                if b == b'\'' {
                    self.in_single_quote = true;
                    self.current.push(b'\'');
                    i += 1;
                    continue;
                }

                if b == b'"' {
                    self.in_double_quote = true;
                    self.current.push(b'"');
                    i += 1;
                    continue;
                }

                if b == b'`' {
                    self.in_backtick = true;
                    self.current.push(b'`');
                    i += 1;
                    continue;
                }

                if b == b'$' {
                    let mut j = i + 1;
                    while j < len && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                        j += 1;
                    }
                    if j < len && bytes[j] == b'$' {
                        let tag = &bytes[i..=j];
                        self.dollar_quote_tag = Some(tag.to_vec());
                        self.current.extend_from_slice(tag);
                        self.dollar_quote_min_len = self.current.len() + tag.len();
                        i = j + 1;
                        continue;
                    }
                }

                if b == b';' {
                    i += 1;
                    self.line_pos = i;
                    let position = self.line_start_offset.saturating_add(i as u64);
                    if let Some(stmt) = take_current(&mut self.current, position) {
                        return Ok(Some(stmt));
                    }
                    continue;
                }

                self.current.push(b);
                i += 1;
            }

            self.line_pos = i;
        }
    }
}

fn take_current(current: &mut Vec<u8>, bytes_read: u64) -> Option<ParsedStatement> {
    let trimmed = {
        let text = String::from_utf8_lossy(current);
        let trimmed = text.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    };
    current.clear();
    trimmed.map(|sql| ParsedStatement { sql, bytes_read })
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use std::io::{BufReader, Cursor, Read};

    #[test]
    fn streams_multiple_statements_on_single_line_and_tracks_bytes_read() {
        let input = "SELECT 1; SELECT 2; SELECT 3;";
        let mut reader = BackupStatementReader::new(BufReader::new(Cursor::new(input.as_bytes())));
        let mut statements = Vec::new();
        let mut offsets = Vec::new();

        while let Some(stmt) = reader.next_statement().unwrap() {
            statements.push(stmt.sql);
            offsets.push(stmt.bytes_read);
        }

        assert_eq!(statements, vec!["SELECT 1", "SELECT 2", "SELECT 3"]);
        assert!(offsets.windows(2).all(|w| w[0] < w[1]));
        assert_eq!(offsets.last().copied(), Some(input.len() as u64));
        assert_eq!(reader.bytes_read(), input.len() as u64);
    }

    #[test]
    fn preserves_quotes_comments_and_dollar_quotes_under_tiny_chunk_reads() {
        let sql = r#"
        -- Multi-statement SQL with quotes, backticks, dollar quotes, and comments
        CREATE TABLE "my""table;1" (`col``;1` INT, "col;2" TEXT);
        /* Multi-line
           block comment; with semicolons;
        */
        INSERT INTO "my""table;1" VALUES (1, 'it''s a; test');
        DO $body$
        BEGIN
            PERFORM 1; -- comment inside dollar quote;
        END
        $body$;
        "#;

        struct TinyChunkReader<'a> {
            data: &'a [u8],
            pos: usize,
        }
        impl Read for TinyChunkReader<'_> {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                if self.pos >= self.data.len() {
                    return Ok(0);
                }
                let n = std::cmp::min(buf.len(), std::cmp::min(3, self.data.len() - self.pos));
                buf[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
                self.pos += n;
                Ok(n)
            }
        }

        let mut reader = BackupStatementReader::new(BufReader::new(TinyChunkReader {
            data: sql.as_bytes(),
            pos: 0,
        }));
        let mut out = Vec::new();
        while let Some(stmt) = reader.next_statement().unwrap() {
            out.push(stmt.sql);
        }

        assert_eq!(out.len(), 3);
        assert_eq!(
            out[0],
            "CREATE TABLE \"my\"\"table;1\" (`col``;1` INT, \"col;2\" TEXT)"
        );
        assert_eq!(
            out[1],
            "INSERT INTO \"my\"\"table;1\" VALUES (1, 'it''s a; test')"
        );
        assert!(out[2].starts_with("DO $body$"));
        assert!(out[2].ends_with("$body$"));
    }

    #[test]
    fn streams_large_statement_count_without_buffering_all() {
        struct RepeatingStatements {
            remaining: usize,
            buf: Vec<u8>,
            pos: usize,
        }
        impl Read for RepeatingStatements {
            fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
                if self.pos >= self.buf.len() {
                    if self.remaining == 0 {
                        return Ok(0);
                    }
                    self.remaining -= 1;
                    self.buf = format!("INSERT INTO t VALUES ({});\n", self.remaining).into_bytes();
                    self.pos = 0;
                }
                let n = std::cmp::min(out.len(), self.buf.len() - self.pos);
                out[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
                self.pos += n;
                Ok(n)
            }
        }

        let mut reader = BackupStatementReader::new(BufReader::new(RepeatingStatements {
            remaining: 20_000,
            buf: Vec::new(),
            pos: 0,
        }));
        let mut count = 0usize;
        let mut last_bytes = 0u64;
        while let Some(stmt) = reader.next_statement().unwrap() {
            assert!(stmt.bytes_read >= last_bytes);
            last_bytes = stmt.bytes_read;
            count += 1;
        }
        assert_eq!(count, 20_000);
        assert!(last_bytes > 200_000);
    }
}
