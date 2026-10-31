use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tokio::sync::watch;

use crate::error::AppError;

#[derive(Clone, Default)]
pub(crate) struct QueryCancellations {
    requests: Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
}

pub(crate) struct QueryRegistration {
    id: String,
    requests: Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
}

impl QueryCancellations {
    #[allow(clippy::expect_used)] // poisoning means a panic already happened
    pub(crate) fn register(
        &self,
        id: &str,
    ) -> Result<(QueryRegistration, watch::Receiver<bool>), AppError> {
        if id.is_empty() {
            return Err(AppError::new("Query request ID must not be empty"));
        }
        let mut requests = self.requests.lock().expect("mutex poisoned");
        if requests.contains_key(id) {
            return Err(AppError::new("Query request ID is already active"));
        }
        let (sender, receiver) = watch::channel(false);
        requests.insert(id.to_owned(), sender);
        Ok((
            QueryRegistration {
                id: id.to_owned(),
                requests: self.requests.clone(),
            },
            receiver,
        ))
    }

    #[allow(clippy::expect_used)] // poisoning means a panic already happened
    pub(crate) fn cancel(&self, id: &str) -> bool {
        let requests = self.requests.lock().expect("mutex poisoned");
        requests.get(id).is_some_and(|sender| {
            sender.send_replace(true);
            true
        })
    }
}

impl Drop for QueryRegistration {
    #[allow(clippy::expect_used)] // poisoning means a panic already happened
    fn drop(&mut self) {
        self.requests
            .lock()
            .expect("mutex poisoned")
            .remove(&self.id);
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancellation_is_retained_and_registration_is_removed_on_drop() {
        let registry = QueryCancellations::default();
        let (guard, mut receiver) = registry.register("request").unwrap();
        assert!(registry.register("request").is_err());
        assert!(registry.cancel("request"));
        receiver.changed().await.unwrap();
        assert!(*receiver.borrow());
        drop(guard);
        assert!(!registry.cancel("request"));
        assert!(registry.register("request").is_ok());
    }
}
