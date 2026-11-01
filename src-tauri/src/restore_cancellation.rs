//! Coordinate a restore stop request with its final commit or completion.

use std::sync::atomic::{AtomicU8, Ordering};

const RUNNING: u8 = 0;
const CANCELLED: u8 = 1;
const FINISHING: u8 = 2;

#[derive(Default)]
pub struct RestoreCancellation(AtomicU8);

impl RestoreCancellation {
    pub(crate) fn cancel(&self) -> bool {
        matches!(
            self.0
                .compare_exchange(RUNNING, CANCELLED, Ordering::AcqRel, Ordering::Acquire),
            Ok(_) | Err(CANCELLED)
        )
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Acquire) == CANCELLED
    }

    /// A successful transition makes later cancel requests fail before commit begins.
    pub(crate) fn begin_finish(&self) -> bool {
        matches!(
            self.0
                .compare_exchange(RUNNING, FINISHING, Ordering::AcqRel, Ordering::Acquire),
            Ok(_) | Err(FINISHING)
        )
    }
}

pub(crate) fn cancelled(cancel: Option<&RestoreCancellation>) -> bool {
    cancel.is_some_and(RestoreCancellation::is_cancelled)
}

pub(crate) fn begin_finish(cancel: Option<&RestoreCancellation>) -> bool {
    cancel.is_none_or(RestoreCancellation::begin_finish)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier};

    #[test]
    fn cancel_and_finish_have_exactly_one_winner() {
        for _ in 0..100 {
            let state = Arc::new(RestoreCancellation::default());
            let barrier = Arc::new(Barrier::new(2));
            let other_state = state.clone();
            let other_barrier = barrier.clone();
            let thread = std::thread::spawn(move || {
                other_barrier.wait();
                other_state.cancel()
            });
            barrier.wait();
            let finishing = state.begin_finish();
            assert_ne!(thread.join().unwrap(), finishing);
        }
    }
}
