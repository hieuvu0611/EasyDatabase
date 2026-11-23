//! Coordination between a backup cancellation request and publishing its file.

use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::task::{Context, Poll};

use tokio::io::AsyncWrite;

const RUNNING: u8 = 0;
const CANCELLED: u8 = 1;
const PUBLISHING: u8 = 2;

pub struct BackupCancellation {
    state: AtomicU8,
    interrupted: AtomicBool,
    notify: tokio::sync::watch::Sender<bool>,
}

impl Default for BackupCancellation {
    fn default() -> Self {
        let (notify, _) = tokio::sync::watch::channel(false);
        Self {
            state: AtomicU8::new(RUNNING),
            interrupted: AtomicBool::new(false),
            notify,
        }
    }
}

impl BackupCancellation {
    /// Once publishing starts, cancellation must not be reported as accepted.
    pub(crate) fn cancel(&self) -> bool {
        match self
            .state
            .compare_exchange(RUNNING, CANCELLED, Ordering::AcqRel, Ordering::Acquire)
        {
            Ok(_) | Err(CANCELLED) => {
                self.notify.send_replace(true);
                true
            }
            Err(_) => false,
        }
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.state.load(Ordering::Acquire) == CANCELLED
    }

    pub(crate) async fn cancelled(&self) {
        let mut receiver = self.notify.subscribe();
        if self.is_cancelled() {
            return;
        }
        while receiver.changed().await.is_ok() {
            if *receiver.borrow_and_update() {
                return;
            }
        }
    }

    pub(crate) fn begin_publish(&self) -> bool {
        self.state
            .compare_exchange(RUNNING, PUBLISHING, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    pub(crate) fn was_interrupted(&self) -> bool {
        self.interrupted.load(Ordering::Acquire)
    }

    pub(crate) fn mark_interrupted(&self) {
        self.interrupted.store(true, Ordering::Release);
    }

    fn check_write(&self) -> std::io::Result<()> {
        if self.is_cancelled() {
            self.interrupted.store(true, Ordering::Release);
            return Err(std::io::Error::other("Backup cancellation requested"));
        }
        Ok(())
    }
}

/// Checks cancellation on every write, including writes held in a buffered writer.
pub(crate) struct CancellableWriter<'a, W> {
    inner: W,
    cancellation: &'a BackupCancellation,
}

impl<'a, W> CancellableWriter<'a, W> {
    pub(crate) fn new(inner: W, cancellation: &'a BackupCancellation) -> Self {
        Self {
            inner,
            cancellation,
        }
    }
}

impl<W: AsyncWrite + Unpin> AsyncWrite for CancellableWriter<'_, W> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        self.cancellation.check_write()?;
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        self.cancellation.check_write()?;
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_and_publication_are_mutually_exclusive() {
        let cancelled = BackupCancellation::default();
        assert!(cancelled.cancel());
        assert!(cancelled.cancel());
        assert!(cancelled.is_cancelled());
        assert!(!cancelled.begin_publish());

        let published = BackupCancellation::default();
        assert!(published.begin_publish());
        assert!(!published.cancel());
        assert!(!published.is_cancelled());
    }

    #[test]
    fn cancellation_racing_publication_has_one_winner() {
        use std::sync::{Arc, Barrier};

        for _ in 0..100 {
            let state = Arc::new(BackupCancellation::default());
            let barrier = Arc::new(Barrier::new(2));
            let other_state = state.clone();
            let other_barrier = barrier.clone();
            let cancel = std::thread::spawn(move || {
                other_barrier.wait();
                other_state.cancel()
            });
            barrier.wait();
            let publish = state.begin_publish();
            assert_ne!(cancel.join().unwrap(), publish);
        }
    }

    #[tokio::test]
    async fn cancellation_wakes_waiters_and_late_subscribers() {
        use std::sync::Arc;
        let state = Arc::new(BackupCancellation::default());
        let waiter_state = state.clone();
        let waiter = tokio::spawn(async move { waiter_state.cancelled().await });
        tokio::task::yield_now().await;
        assert!(state.cancel());
        tokio::time::timeout(std::time::Duration::from_secs(1), waiter)
            .await
            .unwrap()
            .unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(1), state.cancelled())
            .await
            .unwrap();
    }
}
