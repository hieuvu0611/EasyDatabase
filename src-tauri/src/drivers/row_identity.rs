use crate::{error::AppError, model::ColumnInfo};

/// Structured row mutations currently carry only one key column.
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
            "Cannot update or delete rows in table {table}: structured edits require exactly one primary key column."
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

#[cfg(test)]
mod tests {
    use super::validate_single_primary_key;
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
}
