use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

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
    ) -> Result<
        (
            QueryRegistration,
            watch::Receiver<bool>,
            watch::Sender<bool>,
        ),
        AppError,
    > {
        if id.is_empty() {
            return Err(AppError::new("Query request ID must not be empty"));
        }
        let mut requests = self.requests.lock().expect("mutex poisoned");
        if requests.contains_key(id) {
            return Err(AppError::new("Query request ID is already active"));
        }
        let (sender, receiver) = watch::channel(false);
        requests.insert(id.to_owned(), sender.clone());
        Ok((
            QueryRegistration {
                id: id.to_owned(),
                requests: self.requests.clone(),
            },
            receiver,
            sender,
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

struct CancelOnDrop(Option<watch::Sender<bool>>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        let Some(sender) = self.0.take() else { return };
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            eprintln!("Cannot stop abandoned query: async runtime is unavailable");
            return;
        };
        runtime.spawn(async move {
            let mut delay = Duration::from_secs(1);
            loop {
                if sender.send(true).is_err() {
                    break;
                }
                tokio::select! {
                    _ = sender.closed() => break,
                    _ = tokio::time::sleep(delay) => {}
                }
                delay = (delay * 2).min(Duration::from_secs(30));
            }
        });
    }
}

/// Keep execution and its driver resources alive if the caller's future is dropped.
pub(crate) async fn run_managed<T, F>(
    registration: QueryRegistration,
    sender: watch::Sender<bool>,
    execution: F,
) -> Result<T, AppError>
where
    T: Send + 'static,
    F: Future<Output = Result<T, AppError>> + Send + 'static,
{
    let task = tokio::spawn(async move {
        let _registration = registration;
        execution.await
    });
    let mut cancel_on_drop = CancelOnDrop(Some(sender));
    let result = task
        .await
        .map_err(|error| AppError::new(format!("Query task failed: {error}")));
    cancel_on_drop.0 = None;
    result?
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
        let (guard, mut receiver, _sender) = registry.register("request").unwrap();
        assert!(registry.register("request").is_err());
        assert!(registry.cancel("request"));
        receiver.changed().await.unwrap();
        assert!(*receiver.borrow());
        drop(guard);
        assert!(!registry.cancel("request"));
        assert!(registry.register("request").is_ok());
    }

    #[tokio::test]
    async fn abandoned_execution_is_cancelled_before_registration_is_reused() {
        let registry = QueryCancellations::default();
        let (guard, mut receiver, sender) = registry.register("request").unwrap();
        let (started, ready) = tokio::sync::oneshot::channel();
        let (finished, stopped) = tokio::sync::oneshot::channel();
        let caller = tokio::spawn(run_managed(guard, sender, async move {
            started.send(()).unwrap();
            receiver.changed().await.unwrap();
            assert!(*receiver.borrow());
            finished.send(()).unwrap();
            Ok(())
        }));
        ready.await.unwrap();
        caller.abort();
        assert!(caller.await.is_err());
        tokio::time::timeout(Duration::from_secs(3), stopped)
            .await
            .unwrap()
            .unwrap();
        tokio::time::timeout(Duration::from_secs(3), async {
            while registry.cancel("request") {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        let (_next_guard, next_receiver, _next_sender) = registry.register("request").unwrap();
        tokio::time::sleep(Duration::from_millis(1200)).await;
        assert!(!*next_receiver.borrow());
    }
}
