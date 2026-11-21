use std::collections::{HashMap, HashSet};

use mongodb::bson::{self, Bson, Document};
use mongodb::options::CreateCollectionOptions;

use super::{extract_parens, parse_json_doc, parse_json_docs_array, parse_mongo_insert_statement};
use super::{split_top_level_comma, MongoDriver};
use crate::drivers::strip_leading_comments;
use crate::error::AppError;

const VIEW_CATALOG: &str = "system.views";

pub(super) fn read_backup_catalog_entry(
    entry: &Document,
) -> Result<(&str, Option<&Document>), AppError> {
    let name = entry.get_str("name").map_err(|err| {
        AppError::new(format!("Invalid name in MongoDB collection catalog: {err}"))
    })?;
    let kind = entry.get_str("type").map_err(|err| {
        AppError::new(format!("Invalid MongoDB collection type for {name}: {err}"))
    })?;
    let view_options = if kind == "view" {
        Some(entry.get_document("options").map_err(|err| {
            AppError::new(format!("Invalid options for MongoDB view {name}: {err}"))
        })?)
    } else {
        None
    };
    Ok((name, view_options))
}

pub(super) fn format_view_creation(name: &str, options: Document) -> String {
    format!(
        "db.createCollection({}, {});\n",
        serde_json::json!(name),
        Bson::Document(options).into_canonical_extjson(),
    )
}

fn read_legacy_view(mut metadata: Document) -> Result<(String, CreateCollectionOptions), AppError> {
    let id = metadata.remove("_id").and_then(|value| match value {
        Bson::String(id) => Some(id),
        _ => None,
    });
    let (_, view) = id
        .as_deref()
        .and_then(|id| id.split_once('.'))
        .filter(|(db, view)| !db.is_empty() && !view.is_empty())
        .ok_or_else(|| AppError::new("Invalid MongoDB view namespace in legacy backup"))?;
    Ok((view.to_owned(), view_options(view, metadata)?))
}

fn view_options(name: &str, options: Document) -> Result<CreateCollectionOptions, AppError> {
    let options: CreateCollectionOptions = bson::from_document(options)
        .map_err(|err| AppError::new(format!("Invalid options for MongoDB view {name}: {err}")))?;
    if options.view_on.as_deref().is_none_or(str::is_empty) {
        return Err(AppError::new(format!(
            "MongoDB view {name} is missing its source collection"
        )));
    }
    Ok(options)
}

/// Older EasyDatabase backups wrote view definitions as catalog inserts and dumped
/// query results from the views as collections. Restore each definition and skip its result rows.
pub(super) fn legacy_view_replacements(
    statements: &[String],
) -> Result<HashMap<usize, String>, AppError> {
    let mut replacements = HashMap::new();
    let mut views = HashSet::new();
    for (index, statement) in statements.iter().enumerate() {
        if !statement.contains(VIEW_CATALOG) {
            continue;
        }
        if let Some((collection, payload)) =
            parse_mongo_insert_statement(strip_leading_comments(statement))
        {
            if collection != VIEW_CATALOG {
                continue;
            }
            // The legacy writer emits one insert statement per catalog record.
            let definitions = parse_json_docs_array(&payload)?;
            let [definition] = definitions.as_slice() else {
                return Err(AppError::new(
                    "Expected one MongoDB view definition per backup statement",
                ));
            };
            let (name, options) = read_legacy_view(definition.clone())?;
            let options = bson::to_document(&options).map_err(|err| {
                AppError::new(format!("Failed to encode MongoDB view {name}: {err}"))
            })?;
            replacements.insert(index, format_view_creation(&name, options));
            views.insert(name);
        }
    }
    if !views.is_empty() {
        for (index, statement) in statements.iter().enumerate() {
            if parse_mongo_insert_statement(strip_leading_comments(statement))
                .is_some_and(|(collection, _)| views.contains(&collection))
            {
                replacements.insert(index, String::new());
            }
        }
    }
    Ok(replacements)
}

fn parse_view_creation(
    statement: &str,
) -> Result<Option<(String, CreateCollectionOptions)>, AppError> {
    let Some(after) = statement.strip_prefix("db.createCollection") else {
        return Ok(None);
    };
    let Some((args, rest)) = extract_parens(after.trim_start()) else {
        return Ok(None);
    };
    let parts = split_top_level_comma(&args);
    let [name, options] = parts.as_slice() else {
        return Ok(None);
    };
    if !rest.trim().trim_end_matches(';').trim().is_empty() {
        return Ok(None);
    }
    let name: String = serde_json::from_str(name)
        .map_err(|err| AppError::new(format!("Invalid MongoDB view name: {err}")))?;
    let options = view_options(&name, parse_json_doc(options)?)?;
    Ok(Some((name, options)))
}

impl MongoDriver {
    pub(super) async fn run_restore_statement(
        &self,
        database: &mongodb::Database,
        statement: &str,
    ) -> Result<(), AppError> {
        if let Some((name, options)) = parse_view_creation(statement)? {
            database
                .create_collection(name)
                .with_options(options)
                .await?;
        } else {
            self.run_mql(database.name(), statement).await?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mongodb::bson::doc;

    #[test]
    fn backup_catalog_ignores_unrecognized_options_for_data_collections() -> Result<(), AppError> {
        let entry = doc! {
            "name": "orders",
            "type": "collection",
            "options": { "validationAction": "errorAndLog" },
        };

        assert_eq!(read_backup_catalog_entry(&entry)?, ("orders", None));
        Ok(())
    }
}
