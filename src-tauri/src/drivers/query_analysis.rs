use super::*;

/// Remove leading SQL line comments (-- ...), JS line comments (// ...), and block comments (/* ... */).
pub fn strip_leading_comments(mut sql: &str) -> &str {
    loop {
        sql = sql.trim_start();
        if sql.starts_with("--") || sql.starts_with("//") {
            if let Some(pos) = sql.find('\n') {
                sql = &sql[pos + 1..];
            } else {
                return "";
            }
        } else if sql.starts_with("/*") {
            if let Some(pos) = sql.find("*/") {
                sql = &sql[pos + 2..];
            } else {
                return "";
            }
        } else {
            break;
        }
    }
    sql
}

/// Split an SQL script into individual statements by semicolon `;`,
/// taking care not to split semicolons inside strings (`'...'`),
/// double-quoted identifiers (`"..."`), backticks (`` `...` ``),
/// comments (`--` and `/* */`), and PostgreSQL dollar-quoted strings (`$$...$$` or `$tag$...$tag$`).
pub(crate) fn schema_script_statements(sql: &str) -> Result<Vec<String>, AppError> {
    let statements = split_sql_statements(sql);
    if statements.is_empty() {
        return Err(AppError::new("Schema script is empty"));
    }
    for statement in &statements {
        let first = strip_leading_comments(statement)
            .split(|ch: char| !ch.is_ascii_alphabetic())
            .next()
            .unwrap_or("")
            .to_ascii_uppercase();
        if !matches!(first.as_str(), "CREATE" | "ALTER" | "DROP" | "RENAME") {
            return Err(AppError::new(
                "Only schema DDL statements are allowed in schema scripts",
            ));
        }
    }
    Ok(statements)
}

pub fn split_sql_statements(sql: &str) -> Vec<String> {
    let mut statements = Vec::new();
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut start = 0;

    while i < len {
        // Line comment: -- ... \n
        if bytes[i] == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // Block comment: /* ... */
        if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            if i + 1 < len {
                i += 2;
            } else {
                i = len;
            }
            continue;
        }

        // Single-quote string: '...'
        if bytes[i] == b'\'' {
            i += 1;
            while i < len {
                if bytes[i] == b'\'' {
                    if i + 1 < len && bytes[i + 1] == b'\'' {
                        i += 2; // escaped ''
                    } else {
                        i += 1; // closing '
                        break;
                    }
                } else if bytes[i] == b'\\' && i + 1 < len {
                    i += 2; // escaped \char
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Double-quote identifier: "..."
        if bytes[i] == b'"' {
            i += 1;
            while i < len {
                if bytes[i] == b'"' {
                    if i + 1 < len && bytes[i + 1] == b'"' {
                        i += 2; // escaped ""
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Backtick identifier: `...`
        if bytes[i] == b'`' {
            i += 1;
            while i < len {
                if bytes[i] == b'`' {
                    if i + 1 < len && bytes[i + 1] == b'`' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // PostgreSQL dollar-quoted string: $tag$...$tag$ or $$...$$
        if bytes[i] == b'$' {
            let mut tag_end = i + 1;
            while tag_end < len
                && (bytes[tag_end].is_ascii_alphanumeric() || bytes[tag_end] == b'_')
            {
                tag_end += 1;
            }
            if tag_end < len && bytes[tag_end] == b'$' {
                let tag = &sql[i..=tag_end];
                i = tag_end + 1;
                if let Some(close_offset) = sql[i..].find(tag) {
                    i += close_offset + tag.len();
                } else {
                    i = len;
                }
                continue;
            }
        }

        // Statement separator: ;
        if bytes[i] == b';' {
            let stmt = sql[start..i].trim();
            if !strip_leading_comments(stmt).trim().is_empty() {
                statements.push(stmt.to_string());
            }
            i += 1;
            start = i;
            continue;
        }

        i += 1;
    }

    if start < len {
        let stmt = sql[start..].trim();
        if !strip_leading_comments(stmt).trim().is_empty() {
            statements.push(stmt.to_string());
        }
    }

    statements
}

pub(super) fn is_read_only_mongo_query(trimmed: &str) -> bool {
    if trimmed.is_empty() {
        return true;
    }
    let upper = trimmed.to_uppercase();
    if upper.starts_with("SELECT") {
        return is_read_only_sql_stmt(trimmed);
    }

    let Some(paren_idx) = trimmed.find('(') else {
        return false;
    };
    let header = trimmed[..paren_idx].trim();
    let Some(dot_idx) = header.rfind('.') else {
        return false;
    };
    let prefix = header[..dot_idx].trim();
    let method = header[dot_idx + 1..].trim();

    if !prefix.to_ascii_lowercase().starts_with("db.") || prefix.len() <= 3 {
        return false;
    }

    let is_read_method = matches!(
        method.to_ascii_lowercase().as_str(),
        "find"
            | "findone"
            | "count"
            | "countdocuments"
            | "estimateddocumentcount"
            | "distinct"
            | "aggregate"
    );
    if !is_read_method {
        return false;
    }

    let Some((first_args, mut after)) = mongo_utils::extract_parens(&trimmed[paren_idx..]) else {
        return false;
    };

    if method.eq_ignore_ascii_case("aggregate")
        && (first_args.contains("$out") || first_args.contains("$merge"))
    {
        return false;
    }

    after = after.trim().trim_end_matches(';').trim();
    while !after.is_empty() {
        let Some(rest) = after.strip_prefix('.') else {
            return false;
        };
        let Some(next_paren) = rest.find('(') else {
            return false;
        };
        let chained_method = rest[..next_paren].trim().to_ascii_lowercase();
        let is_safe_chain = matches!(
            chained_method.as_str(),
            "sort"
                | "limit"
                | "skip"
                | "project"
                | "projection"
                | "hint"
                | "collation"
                | "batchsize"
                | "maxtimems"
                | "pretty"
                | "toarray"
                | "count"
                | "itcount"
                | "explain"
        );
        if !is_safe_chain {
            return false;
        }
        let Some((_, next_after)) = mongo_utils::extract_parens(&rest[next_paren..]) else {
            return false;
        };
        after = next_after.trim().trim_end_matches(';').trim();
    }

    true
}

pub(super) fn extract_sql_keywords(sql: &str) -> Vec<String> {
    let mut words = Vec::new();
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i < len {
        // Line comments: -- ... \n or // ... \n
        if (bytes[i] == b'-' && i + 1 < len && bytes[i + 1] == b'-')
            || (bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'/')
        {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // Block comment: /* ... */
        if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            if i + 1 < len {
                i += 2;
            } else {
                i = len;
            }
            continue;
        }

        // Single-quote string: '...'
        if bytes[i] == b'\'' {
            i += 1;
            while i < len {
                if bytes[i] == b'\'' {
                    if i + 1 < len && bytes[i + 1] == b'\'' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Double-quote identifier: "..."
        if bytes[i] == b'"' {
            i += 1;
            while i < len {
                if bytes[i] == b'"' {
                    if i + 1 < len && bytes[i + 1] == b'"' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Backtick identifier: `...`
        if bytes[i] == b'`' {
            i += 1;
            while i < len {
                if bytes[i] == b'`' {
                    if i + 1 < len && bytes[i + 1] == b'`' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // PostgreSQL dollar-quoted string: $tag$...$tag$ or $$...$$
        if bytes[i] == b'$' {
            let mut tag_end = i + 1;
            while tag_end < len
                && (bytes[tag_end].is_ascii_alphanumeric() || bytes[tag_end] == b'_')
            {
                tag_end += 1;
            }
            if tag_end < len && bytes[tag_end] == b'$' {
                let tag = &sql[i..=tag_end];
                i = tag_end + 1;
                if let Some(close_offset) = sql[i..].find(tag) {
                    i += close_offset + tag.len();
                } else {
                    i = len;
                }
                continue;
            }
        }

        // Keyword / identifier
        if bytes[i].is_ascii_alphabetic() || bytes[i] == b'_' {
            let start = i;
            i += 1;
            while i < len
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'$')
            {
                i += 1;
            }
            words.push(sql[start..i].to_ascii_uppercase());
            continue;
        }

        i += 1;
    }

    words
}

pub(super) fn is_read_only_sql_stmt(stmt: &str) -> bool {
    let mut rest = strip_leading_comments(stmt).trim();
    if rest.is_empty() {
        return true;
    }

    // Allow leading '(' (and comments/whitespace between parens) before SELECT / WITH / VALUES
    while let Some(after_paren) = rest.strip_prefix('(') {
        rest = strip_leading_comments(after_paren).trim();
    }

    if !rest
        .as_bytes()
        .first()
        .is_some_and(|b| b.is_ascii_alphabetic())
    {
        return false;
    }

    let words = extract_sql_keywords(stmt);
    let Some(first_word) = words.first().map(String::as_str) else {
        return false;
    };

    let is_query_keyword = matches!(
        first_word,
        "SELECT"
            | "SHOW"
            | "DESCRIBE"
            | "DESC"
            | "EXPLAIN"
            | "PRAGMA"
            | "VALUES"
            | "WITH"
            | "TABLE"
    );

    if !is_query_keyword {
        return false;
    }

    let check_into = matches!(first_word, "SELECT" | "WITH" | "EXPLAIN");

    for (idx, word) in words.iter().enumerate() {
        match word.as_str() {
            "INSERT" | "DELETE" | "DROP" | "ALTER" | "TRUNCATE" | "CREATE" | "REPLACE"
            | "MERGE" | "GRANT" | "REVOKE" | "COPY" | "CALL" | "DO" | "EXEC" | "EXECUTE"
            | "SET" | "RESET" | "VACUUM" | "REINDEX" | "CLUSTER" | "COMMENT" | "SECURITY"
            | "LOCK" => {
                return false;
            }
            "UPDATE" => {
                // Allow `FOR UPDATE` and `FOR NO KEY UPDATE`
                let prev = idx
                    .checked_sub(1)
                    .and_then(|p| words.get(p))
                    .map(String::as_str);
                let allowed_for_update = prev == Some("FOR")
                    || (prev == Some("KEY")
                        && idx >= 3
                        && words.get(idx - 2).map(String::as_str) == Some("NO")
                        && words.get(idx - 3).map(String::as_str) == Some("FOR"));
                if !allowed_for_update {
                    return false;
                }
            }
            "INTO" if check_into => {
                return false;
            }
            _ => {}
        }
    }

    true
}

/// `SELECT * FROM <table_sql> WHERE <pk> IN (<literals>)` where `table_sql` is already quoted.
#[must_use]
pub(crate) fn render_select_from(
    renderer: &dyn export_stream::SqlRenderer,
    table_sql: &str,
    pk_column: &str,
    pk_values: &[serde_json::Value],
) -> String {
    let list = pk_values
        .iter()
        .map(|v| renderer.literal(v))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "SELECT * FROM {table_sql} WHERE {} IN ({list})",
        renderer.quote_ident(pk_column)
    )
}

/// Same, quoting a possibly dotted table name (`schema.table`) per segment.
#[must_use]
pub(crate) fn render_select_by_pk(
    renderer: &dyn export_stream::SqlRenderer,
    table: &str,
    pk_column: &str,
    pk_values: &[serde_json::Value],
) -> String {
    let table_sql = table
        .split('.')
        .map(|part| renderer.quote_ident(part))
        .collect::<Vec<_>>()
        .join(".");
    render_select_from(renderer, &table_sql, pk_column, pk_values)
}

pub(crate) fn is_read_only_sql(query: &str) -> bool {
    let stripped = strip_leading_comments(query);
    let trimmed = stripped.trim();
    let stmts = split_sql_statements(query);
    if stmts.is_empty() {
        return trimmed.is_empty();
    }
    stmts.iter().all(|stmt| is_read_only_sql_stmt(stmt))
}

pub(crate) fn is_read_only_mongo(query: &str) -> bool {
    let stripped = strip_leading_comments(query);
    is_read_only_mongo_query(stripped.trim())
}

pub(crate) fn is_read_only_redis_command(query: &str) -> bool {
    let stripped = strip_leading_comments(query);
    let trimmed = stripped.trim();
    let upper = trimmed.to_uppercase();
    let cmd = upper.split_whitespace().next().unwrap_or("");
    matches!(
        cmd,
        "GET"
            | "MGET"
            | "HGET"
            | "HGETALL"
            | "HKEYS"
            | "HVALS"
            | "HLEN"
            | "LRANGE"
            | "LLEN"
            | "SMEMBERS"
            | "SCARD"
            | "ZRANGE"
            | "ZCARD"
            | "TTL"
            | "PTTL"
            | "EXISTS"
            | "TYPE"
            | "KEYS"
            | "SCAN"
            | "INFO"
            | "PING"
            | "DBSIZE"
    )
}

/// Check if a query statement is safe for Read-Only mode across engines.
#[cfg(test)]
pub fn is_read_only_query(engine: &str, query: &str) -> bool {
    match engine {
        "mongodb" => is_read_only_mongo(query),
        "redis" => is_read_only_redis_command(query),
        _ => is_read_only_sql(query),
    }
}

/// Shared by PostgresDriver and MysqlDriver run_query.
/// Returns true if all statements in the query are read-only row-returning queries.
pub(crate) fn is_select(sql: &str) -> bool {
    if strip_leading_comments(sql).trim().is_empty() {
        return false;
    }
    let stmts = split_sql_statements(sql);
    if stmts.is_empty() {
        return false;
    }
    stmts.iter().all(|stmt| is_read_only_sql_stmt(stmt))
}

/// Append LIMIT <limit> to a SELECT query if it doesn't already contain a top-level LIMIT.
/// This prevents runaway SELECT * from sending millions of rows over the wire.
pub(crate) fn apply_server_limit(sql: &str, limit: usize) -> String {
    let stripped = strip_leading_comments(sql).trim();
    let upper = stripped.to_uppercase();

    // Only apply to SELECT or WITH statements, not EXPLAIN, SHOW, DESC, or DML
    if !(upper.starts_with("SELECT") || upper.starts_with("WITH")) {
        return sql.to_string();
    }

    // Do not append if the query already has a top-level LIMIT
    if has_top_level_limit(stripped) {
        return sql.to_string();
    }

    // Do not append if query has FOR UPDATE / FOR SHARE at the end
    if upper.contains("FOR UPDATE") || upper.contains("FOR SHARE") {
        return sql.to_string();
    }

    format!("{stripped}\nLIMIT {limit}")
}

pub(super) fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

pub(crate) fn has_top_level_limit(sql: &str) -> bool {
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut paren_depth: usize = 0;

    while i < len {
        let b = bytes[i];

        // Single-quote string: '...'
        if b == b'\'' {
            i += 1;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                } else if bytes[i] == b'\'' {
                    if i + 1 < len && bytes[i + 1] == b'\'' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Double-quote identifier: "..."
        if b == b'"' {
            i += 1;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                } else if bytes[i] == b'"' {
                    if i + 1 < len && bytes[i + 1] == b'"' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Backtick identifier: `...`
        if b == b'`' {
            i += 1;
            while i < len {
                if bytes[i] == b'`' {
                    if i + 1 < len && bytes[i + 1] == b'`' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // PostgreSQL dollar-quoted string: $tag$...$tag$ or $$...$$
        if b == b'$' {
            let mut tag_end = i + 1;
            while tag_end < len
                && (bytes[tag_end].is_ascii_alphanumeric() || bytes[tag_end] == b'_')
            {
                tag_end += 1;
            }
            if tag_end < len && bytes[tag_end] == b'$' {
                let tag = &sql[i..=tag_end];
                i = tag_end + 1;
                if let Some(close_offset) = sql[i..].find(tag) {
                    i += close_offset + tag.len();
                } else {
                    i = len;
                }
                continue;
            }
        }

        // Line comment: -- ... \n
        if b == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // Block comment: /* ... */
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            if i + 1 < len {
                i += 2;
            } else {
                i = len;
            }
            continue;
        }

        if b == b'(' {
            paren_depth += 1;
            i += 1;
            continue;
        }

        if b == b')' {
            paren_depth = paren_depth.saturating_sub(1);
            i += 1;
            continue;
        }

        if paren_depth == 0
            && (i == 0 || !is_ident_char(bytes[i - 1]))
            && i + 5 <= len
            && bytes[i..i + 5].eq_ignore_ascii_case(b"LIMIT")
            && (i + 5 == len || !is_ident_char(bytes[i + 5]))
        {
            return true;
        }

        i += 1;
    }

    false
}
