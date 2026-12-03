use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// A cache per report type. Only blocking workers take this lock during a scan.
pub struct ReportCache<K, V> {
    entries: Mutex<VecDeque<(K, Instant, Arc<V>)>>,
    capacity: usize,
    ttl: Duration,
}

impl<K: PartialEq, V> ReportCache<K, V> {
    pub fn new(capacity: usize, ttl: Duration) -> Self {
        Self {
            entries: Mutex::new(VecDeque::new()),
            capacity,
            ttl,
        }
    }

    pub fn get_or_build(
        &self,
        key: K,
        requested_at: Instant,
        force: bool,
        build: impl FnOnce() -> V,
    ) -> Result<Arc<V>, String> {
        let mut entries = self
            .entries
            .lock()
            .map_err(|_| "Report cache unavailable")?;
        if let Some(i) = entries.iter().position(|(k, _, _)| k == &key) {
            let (_, built_at, result) = &entries[i];
            // A scan completed while this caller was waiting, even if it asked to refresh.
            if *built_at >= requested_at || (!force && built_at.elapsed() < self.ttl) {
                return Ok(Arc::clone(result));
            }
            entries.remove(i);
        }
        let result = Arc::new(build());
        if entries.len() == self.capacity {
            entries.pop_front();
        }
        entries.push_back((key, Instant::now(), result.clone()));
        Ok(result)
    }

    pub fn latest(&self) -> Option<Arc<V>> {
        self.entries
            .try_lock()
            .ok()?
            .back()
            .map(|(_, _, v)| v.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::{
            atomic::{AtomicUsize, Ordering},
            Barrier,
        },
        thread,
    };

    #[test]
    fn concurrent_windows_share_one_scan_and_manual_refresh_still_works() {
        let cache = ReportCache::new(1, Duration::from_secs(30));
        let builds = AtomicUsize::new(0);
        let barrier = Barrier::new(4);
        thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    let request = Instant::now();
                    barrier.wait();
                    let value = cache
                        .get_or_build((), request, true, || builds.fetch_add(1, Ordering::Relaxed))
                        .unwrap();
                    assert_eq!(*value, 0);
                });
            }
        });
        assert_eq!(builds.load(Ordering::Relaxed), 1);
        assert_eq!(
            *cache.get_or_build((), Instant::now(), false, || 9).unwrap(),
            0
        );
        assert_eq!(
            *cache.get_or_build((), Instant::now(), true, || 1).unwrap(),
            1
        );
    }

    #[test]
    fn reports_expire_and_the_number_of_retained_filters_is_bounded() {
        let cache = ReportCache::new(2, Duration::ZERO);
        let request = Instant::now();
        for key in 0..3 {
            cache.get_or_build(key, request, false, || key).unwrap();
        }
        assert_eq!(*cache.get_or_build(0, request, false, || 5).unwrap(), 5);
        assert_eq!(
            *cache.get_or_build(0, Instant::now(), false, || 6).unwrap(),
            6
        );
    }
}
