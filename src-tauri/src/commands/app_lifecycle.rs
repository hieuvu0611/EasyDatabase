use std::sync::atomic::{AtomicBool, Ordering};

static EXIT_CONFIRMED: AtomicBool = AtomicBool::new(false);

#[must_use]
pub fn is_exit_confirmed() -> bool {
    EXIT_CONFIRMED.load(Ordering::SeqCst)
}

pub fn set_exit_confirmed(confirmed: bool) {
    EXIT_CONFIRMED.store(confirmed, Ordering::SeqCst);
}

#[tauri::command]
pub fn exit_app(app_handle: tauri::AppHandle) {
    set_exit_confirmed(true);
    app_handle.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_exit_confirmed_flag_toggle() {
        set_exit_confirmed(false);
        assert!(!is_exit_confirmed());
        set_exit_confirmed(true);
        assert!(is_exit_confirmed());
        set_exit_confirmed(false);
    }
}
