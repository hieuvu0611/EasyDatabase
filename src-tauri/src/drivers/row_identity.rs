use crate::{error::AppError, model::ColumnInfo};

/// Validates callers that only accept single-column primary keys (such as `fetch_rows_by_pk_in`).
pub(super) fn validate_single_primary_key(
    table: &str,
    columns: &[ColumnInfo],
    key_columns: impl IntoIterator<Item = impl AsRef<str>>,
) -> Result<(), AppError> {
    let primary_keys: Vec<&str> = columns
        .iter()
        .filter(|column| column.is_pk)
        .map(|column| column.name.as_str())
        .collect();
    if primary_keys.len() != 1 {
        return Err(AppError::new(format!(
            "Cannot update or delete rows in table {table}: structured edits require a primary key column."
        )));
    }
    if key_columns
        .into_iter()
        .any(|column| column.as_ref() != primary_keys[0])
    {
        return Err(AppError::new(format!(
            "Cannot update or delete rows in table {table}: the supplied key is not its primary key."
        )));
    }
    Ok(())
}

/// Validates that `table` has a primary key (single or composite) and that every row mutation
/// supplies the exact set of primary key columns of `table` without duplicates or missing parts.
pub(super) fn validate_primary_key_rows<'a, I, R>(
    table: &str,
    columns: &[ColumnInfo],
    rows: I,
) -> Result<(), AppError>
where
    I: IntoIterator<Item = R>,
    R: IntoIterator<Item = &'a str>,
{
    let primary_keys: Vec<&str> = columns
        .iter()
        .filter(|column| column.is_pk)
        .map(|column| column.name.as_str())
        .collect();
    if primary_keys.is_empty() {
        return Err(AppError::new(format!(
            "Cannot update or delete rows in table {table}: table has no primary key."
        )));
    }
    for row in rows {
        let supplied: Vec<&str> = row.into_iter().collect();
        if supplied.len() != primary_keys.len()
            || primary_keys
                .iter()
                .any(|pk| supplied.iter().filter(|col| *col == pk).count() != 1)
        {
            return Err(AppError::new(format!(
                "Cannot update or delete rows in table {table}: the supplied key columns do not match its primary key."
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{validate_primary_key_rows, validate_single_primary_key};
    use crate::model::ColumnInfo;

    fn column(name: &str, is_pk: bool) -> ColumnInfo {
        ColumnInfo {
            name: name.into(),
            data_type: "integer".into(),
            nullable: false,
            is_pk,
        }
    }

    #[test]
    fn accepts_only_the_single_primary_key() {
        let columns = vec![column("id", true), column("value", false)];
        assert!(validate_single_primary_key("items", &columns, ["id"]).is_ok());
        assert!(validate_single_primary_key("items", &columns, ["value"]).is_err());
    }

    #[test]
    fn rejects_composite_missing_and_unknown_primary_keys() {
        let composite = vec![column("order_id", true), column("item_id", true)];
        assert!(validate_single_primary_key("items", &composite, ["order_id"]).is_err());
        assert!(validate_single_primary_key("items", &[column("id", false)], ["id"]).is_err());
        assert!(validate_single_primary_key("missing", &[], ["id"]).is_err());
    }

    #[test]
    fn rejects_a_batch_if_any_key_column_is_wrong() {
        let columns = vec![column("id", true), column("other", false)];
        assert!(validate_single_primary_key("items", &columns, ["id", "other"]).is_err());
    }

    #[test]
    fn validate_primary_key_rows_accepts_complete_composite_keys_and_rejects_partial_keys() {
        let composite = vec![
            column("order_id", true),
            column("item_id", true),
            column("qty", false),
        ];
        assert!(validate_primary_key_rows(
            "order_items",
            &composite,
            [vec!["order_id", "item_id"]]
        )
        .is_ok());
        assert!(validate_primary_key_rows(
            "order_items",
            &composite,
            [vec!["item_id", "order_id"]]
        )
        .is_ok());
        assert!(validate_primary_key_rows("order_items", &composite, [vec!["order_id"]]).is_err());
        assert!(validate_primary_key_rows(
            "order_items",
            &composite,
            [vec!["order_id", "order_id"]]
        )
        .is_err());
        assert!(
            validate_primary_key_rows("order_items", &composite, [vec!["order_id", "qty"]])
                .is_err()
        );
        assert!(
            validate_primary_key_rows("keyless", &[column("qty", false)], [vec!["qty"]]).is_err()
        );
    }
}
