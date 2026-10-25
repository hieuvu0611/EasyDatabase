//! Structured row updates with a preview: the backend reads the current rows, the agent only
//! supplies new values, apply is single-use and fails (rolling back) if a row drifted.

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::drivers::Driver;
use crate::error::AppError;
use crate::model::{BatchEditInput, QueryResult, UpdateRowInput};

/// Rows a single change set may touch.
const MAX_CHANGES: usize = 100;
/// How long a previewed change set can still be applied.
pub(crate) const CHANGE_SET_TTL: Duration = Duration::from_secs(30 * 60);

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct RowChange {
    pub pk_value: Value,
    pub values: Map<String, Value>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct RowChangeRequest {
    pub table: String,
    pub pk_column: String,
    pub changes: Vec<RowChange>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct RowDiff {
    pub pk_value: Value,
    pub before: Map<String, Value>,
    pub after: Map<String, Value>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct ChangeSetPreview {
    pub token: String,
    pub table: String,
    pub pk_column: String,
    pub rows: Vec<RowDiff>,
    /// Requested rows whose values already match: nothing to do.
    pub unchanged_pks: Vec<Value>,
    /// Requested primary keys that do not exist.
    pub missing_pks: Vec<Value>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct ChangeSetApplyResult {
    pub rows_applied: u64,
    /// True when re-reading the rows shows every new value in place.
    pub verified: bool,
    /// Primary keys whose stored values differ from what was applied.
    pub mismatches: Vec<Value>,
}

/// Result of comparing a request with the current rows.
#[derive(Debug, Default)]
pub(crate) struct DiffOutcome {
    pub rows: Vec<RowDiff>,
    pub unchanged_pks: Vec<Value>,
    pub missing_pks: Vec<Value>,
}

/// A previewed change set waiting for approval. Single use.
pub struct StoredChangeSet {
    pub conn_id: String,
    pub table: String,
    pub pk_column: String,
    pub rows: Vec<RowDiff>,
    pub created: Instant,
}

/// Equality that tolerates the number-vs-string drift between model JSON and database cells.
fn same_value(a: &Value, b: &Value) -> bool {
    fn norm(v: &Value) -> String {
        match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        }
    }
    norm(a) == norm(b)
}

fn column_index(result: &QueryResult, name: &str) -> Option<usize> {
    result.columns.iter().position(|c| c == name)
}

fn validate_request(req: &RowChangeRequest) -> Result<(), AppError> {
    if req.table.trim().is_empty() || req.pk_column.trim().is_empty() {
        return Err(AppError::new("`table` and `pk_column` are required."));
    }
    if req.changes.is_empty() {
        return Err(AppError::new("`changes` must contain at least one row."));
    }
    if req.changes.len() > MAX_CHANGES {
        return Err(AppError::new(format!(
            "A change set may touch at most {MAX_CHANGES} rows; split it."
        )));
    }
    for change in &req.changes {
        if change.values.is_empty() {
            return Err(AppError::new(
                "Every change needs at least one column value.",
            ));
        }
        if change.values.contains_key(&req.pk_column) {
            return Err(AppError::new("The primary key column cannot be changed."));
        }
    }
    Ok(())
}

/// Compares requested values with the rows the database returned (pure).
pub(crate) fn build_diffs(
    req: &RowChangeRequest,
    current: &QueryResult,
) -> Result<DiffOutcome, AppError> {
    let pk_idx = column_index(current, &req.pk_column)
        .ok_or_else(|| AppError::new(format!("Column `{}` does not exist.", req.pk_column)))?;
    let mut rows = Vec::new();
    let mut unchanged = Vec::new();
    let mut missing = Vec::new();

    for change in &req.changes {
        let Some(row) = current.rows.iter().find(|r| {
            r.get(pk_idx)
                .is_some_and(|v| same_value(v, &change.pk_value))
        }) else {
            missing.push(change.pk_value.clone());
            continue;
        };
        // The key as the database stores it ("7" from the model becomes 7 for an integer key).
        let stored_pk = row
            .get(pk_idx)
            .cloned()
            .unwrap_or_else(|| change.pk_value.clone());
        let mut before = Map::new();
        let mut after = Map::new();
        for (col, new_val) in &change.values {
            let idx = column_index(current, col).ok_or_else(|| {
                AppError::new(format!("Column `{col}` does not exist on `{}`.", req.table))
            })?;
            let old_val = row.get(idx).cloned().unwrap_or(Value::Null);
            if !same_value(&old_val, new_val) {
                before.insert(col.clone(), old_val);
                after.insert(col.clone(), new_val.clone());
            }
        }
        if after.is_empty() {
            unchanged.push(change.pk_value.clone());
        } else {
            rows.push(RowDiff {
                pk_value: stored_pk,
                before,
                after,
            });
        }
    }
    Ok(DiffOutcome {
        rows,
        unchanged_pks: unchanged,
        missing_pks: missing,
    })
}

/// Primary keys whose stored values do not match the applied `after` values (pure).
pub(crate) fn find_mismatches(
    pk_column: &str,
    expected: &[RowDiff],
    current: &QueryResult,
) -> Vec<Value> {
    let Some(pk_idx) = column_index(current, pk_column) else {
        return expected.iter().map(|d| d.pk_value.clone()).collect();
    };
    expected
        .iter()
        .filter(|diff| {
            let Some(row) = current
                .rows
                .iter()
                .find(|r| r.get(pk_idx).is_some_and(|v| same_value(v, &diff.pk_value)))
            else {
                return true;
            };
            diff.after.iter().any(|(col, want)| {
                column_index(current, col)
                    .and_then(|i| row.get(i))
                    .is_none_or(|got| !same_value(got, want))
            })
        })
        .map(|d| d.pk_value.clone())
        .collect()
}

/// Reads the current rows and builds the preview; the caller stores the result under a token.
pub(crate) async fn preview(
    driver: &dyn Driver,
    req: &RowChangeRequest,
) -> Result<DiffOutcome, AppError> {
    validate_request(req)?;
    let pks: Vec<Value> = req.changes.iter().map(|c| c.pk_value.clone()).collect();
    let current = driver
        .fetch_rows_by_pk(&req.table, &req.pk_column, &pks)
        .await?;
    build_diffs(req, &current)
}

/// Applies a stored change set in one transaction (rows must still hold their previewed
/// values), then re-reads the rows to verify the result.
pub(crate) async fn apply(
    driver: &dyn Driver,
    stored: &StoredChangeSet,
) -> Result<ChangeSetApplyResult, AppError> {
    let updates: Vec<UpdateRowInput> = stored
        .rows
        .iter()
        .map(|diff| UpdateRowInput {
            table: stored.table.clone(),
            pk_column: stored.pk_column.clone(),
            pk_value: diff.pk_value.clone(),
            values: diff.after.clone(),
            expected: diff.before.clone(),
        })
        .collect();
    let result = driver
        .apply_batch_edits(BatchEditInput {
            table: stored.table.clone(),
            updates,
            inserts: Vec::new(),
            deletes: Vec::new(),
        })
        .await?;

    let pks: Vec<Value> = stored.rows.iter().map(|d| d.pk_value.clone()).collect();
    let mismatches = match driver
        .fetch_rows_by_pk(&stored.table, &stored.pk_column, &pks)
        .await
    {
        Ok(current) => find_mismatches(&stored.pk_column, &stored.rows, &current),
        // The write succeeded; if the re-read fails the result is simply unverified.
        Err(_) => pks.clone(),
    };
    Ok(ChangeSetApplyResult {
        rows_applied: result.rows_affected.unwrap_or(0),
        verified: mismatches.is_empty(),
        mismatches,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn users() -> QueryResult {
        QueryResult {
            columns: vec!["id".into(), "status".into(), "note".into()],
            rows: vec![
                vec![json!(1), json!("late"), Value::Null],
                vec![json!(2), json!("ok"), json!("x")],
            ],
            ..Default::default()
        }
    }

    fn req(changes: Vec<RowChange>) -> RowChangeRequest {
        RowChangeRequest {
            table: "orders".into(),
            pk_column: "id".into(),
            changes,
        }
    }

    fn diffs(r: &RowChangeRequest, current: &QueryResult) -> DiffOutcome {
        build_diffs(r, current).unwrap_or_else(|e| panic!("diff failed: {e}"))
    }

    fn change(pk: Value, values: Value) -> RowChange {
        RowChange {
            pk_value: pk,
            values: values.as_object().cloned().unwrap_or_default(),
        }
    }

    #[test]
    fn diff_reports_before_after_unchanged_and_missing() {
        let r = req(vec![
            change(json!(1), json!({"status": "ok"})),
            change(json!(2), json!({"status": "ok"})),
            change(json!(9), json!({"status": "ok"})),
        ]);
        let d = diffs(&r, &users());
        assert_eq!(d.rows.len(), 1);
        assert_eq!(d.rows[0].before["status"], json!("late"));
        assert_eq!(d.rows[0].after["status"], json!("ok"));
        assert_eq!(d.unchanged_pks, vec![json!(2)]);
        assert_eq!(d.missing_pks, vec![json!(9)]);
    }

    #[test]
    fn diff_treats_number_and_string_ids_as_the_same_row() {
        let r = req(vec![change(json!("1"), json!({"status": "ok"}))]);
        let d = diffs(&r, &users());
        assert_eq!(d.rows.len(), 1);
        assert!(d.missing_pks.is_empty());
        assert_eq!(
            d.rows[0].pk_value,
            json!(1),
            "the stored key keeps the database type"
        );
    }

    #[test]
    fn diff_rejects_unknown_columns() {
        let r = req(vec![change(json!(1), json!({"nope": 1}))]);
        assert!(build_diffs(&r, &users()).is_err());
    }

    #[test]
    fn setting_null_over_a_value_is_a_change() {
        let r = req(vec![change(json!(2), json!({"note": null}))]);
        let d = diffs(&r, &users());
        assert_eq!(d.rows[0].after["note"], Value::Null);
        assert_eq!(d.rows[0].before["note"], json!("x"));
    }

    #[test]
    fn validation_rejects_empty_oversized_and_pk_changes() {
        assert!(validate_request(&req(vec![])).is_err());
        assert!(validate_request(&req(vec![change(json!(1), json!({}))])).is_err());
        assert!(validate_request(&req(vec![change(json!(1), json!({"id": 5}))])).is_err());
        let many: Vec<RowChange> = (0..=MAX_CHANGES)
            .map(|i| change(json!(i), json!({"status": "ok"})))
            .collect();
        assert!(validate_request(&req(many)).is_err());
        assert!(validate_request(&req(vec![change(json!(1), json!({"status": "ok"}))])).is_ok());
    }

    #[test]
    fn mismatches_flag_rows_that_do_not_hold_the_applied_values() {
        let diffs = vec![
            RowDiff {
                pk_value: json!(1),
                before: json!({"status": "late"})
                    .as_object()
                    .cloned()
                    .unwrap_or_default(),
                after: json!({"status": "ok"})
                    .as_object()
                    .cloned()
                    .unwrap_or_default(),
            },
            RowDiff {
                pk_value: json!(2),
                before: json!({"status": "ok"})
                    .as_object()
                    .cloned()
                    .unwrap_or_default(),
                after: json!({"status": "done"})
                    .as_object()
                    .cloned()
                    .unwrap_or_default(),
            },
        ];
        // Row 1 still reads "late", row 2 is missing from the re-read.
        let current = QueryResult {
            columns: vec!["id".into(), "status".into()],
            rows: vec![vec![json!(1), json!("late")]],
            ..Default::default()
        };
        assert_eq!(
            find_mismatches("id", &diffs, &current),
            vec![json!(1), json!(2)]
        );
    }

    #[test]
    fn unknown_request_fields_are_rejected_at_the_boundary() {
        let parsed: Result<RowChangeRequest, _> = serde_json::from_value(json!({
            "table": "t", "pk_column": "id", "changes": [], "conn_id": "other"
        }));
        assert!(parsed.is_err());
    }
}
