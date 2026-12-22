//! A panic while a lock is held "poisons" a std Mutex, and every later `.lock().unwrap()` would then panic too:
//! one bad request would break the engine until the browser is restarted. `relock` takes the data anyway.
//! (Our guarded data - the SQLite connection, caches - stays valid: SQLite rolls an unfinished transaction back.)
use std::sync::{Mutex, MutexGuard};

pub trait LockExt<T> {
    fn relock(&self) -> MutexGuard<'_, T>;
}

impl<T> LockExt<T> for Mutex<T> {
    fn relock(&self) -> MutexGuard<'_, T> {
        self.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn a_poisoned_lock_is_still_usable() {
        let m = Arc::new(Mutex::new(5));
        let m2 = m.clone();
        let _ = std::thread::spawn(move || {
            let _g = m2.lock().unwrap();
            panic!("boom");
        })
        .join();
        assert!(m.lock().is_err()); // really poisoned
        assert_eq!(*m.relock(), 5);
    }
}
