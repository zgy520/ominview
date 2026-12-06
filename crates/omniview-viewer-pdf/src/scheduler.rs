use omniview_core::CancelToken;
use std::sync::{Condvar, Mutex, OnceLock};

/// 3-tier cooperative priority levels for serialized PDFium FFI execution.
/// Mirrors O'Reilly *Web Performance Engineering* Ch.13 cooperative scheduling:
/// visible page renders preempt thumbnails and background search.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum RenderPriority {
    High = 0,
    Normal = 1,
    Low = 2,
}

impl RenderPriority {
    pub fn from_str_opt(raw: Option<&str>) -> Self {
        match raw {
            Some("low") => Self::Low,
            Some("normal") => Self::Normal,
            _ => Self::High,
        }
    }

    #[inline]
    fn idx(self) -> usize {
        self as usize
    }
}

#[derive(Default)]
struct SchedulerState {
    busy: bool,
    waiting: [usize; 3],
}

impl SchedulerState {
    fn has_higher_priority_waiter(&self, pri: RenderPriority) -> bool {
        let target = pri.idx();
        (0..target).any(|i| self.waiting[i] > 0)
    }
}

pub struct PdfiumScheduler {
    state: Mutex<SchedulerState>,
    cvar: Condvar,
}

pub struct PdfiumPermit<'a> {
    scheduler: &'a PdfiumScheduler,
}

impl Drop for PdfiumPermit<'_> {
    fn drop(&mut self) {
        let mut guard = self
            .scheduler
            .state
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        guard.busy = false;
        self.scheduler.cvar.notify_all();
    }
}

impl PdfiumScheduler {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(SchedulerState::default()),
            cvar: Condvar::new(),
        }
    }

    pub fn global() -> &'static Self {
        static INSTANCE: OnceLock<PdfiumScheduler> = OnceLock::new();
        INSTANCE.get_or_init(PdfiumScheduler::new)
    }

    /// Acquires exclusive FFI execution access, respecting priority ordering and cancellation.
    /// Returns `None` if `cancel` is triggered before acquiring the permit.
    pub fn acquire(
        &self,
        priority: RenderPriority,
        cancel: Option<&CancelToken>,
    ) -> Option<PdfiumPermit<'_>> {
        if cancel.is_some_and(CancelToken::is_cancelled) {
            return None;
        }
        let mut guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        guard.waiting[priority.idx()] += 1;

        while guard.busy || guard.has_higher_priority_waiter(priority) {
            if cancel.is_some_and(CancelToken::is_cancelled) {
                guard.waiting[priority.idx()] -= 1;
                self.cvar.notify_all();
                return None;
            }
            guard = self.cvar.wait(guard).unwrap_or_else(|p| p.into_inner());
        }

        guard.waiting[priority.idx()] -= 1;
        if cancel.is_some_and(CancelToken::is_cancelled) {
            self.cvar.notify_all();
            return None;
        }
        guard.busy = true;
        Some(PdfiumPermit { scheduler: self })
    }

    /// Returns true if any High-priority task is currently waiting for FFI access.
    pub fn has_high_priority_waiter(&self) -> bool {
        let guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        guard.waiting[RenderPriority::High.idx()] > 0
    }
}

impl Default for PdfiumScheduler {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::thread;
    use std::time::Duration;

    #[test]
    fn high_priority_preempts_low_priority_waiters() {
        let sched = Arc::new(PdfiumScheduler::new());
        let order = Arc::new(Mutex::new(Vec::<&'static str>::new()));

        let hold = sched.acquire(RenderPriority::High, None).unwrap();

        let s_low = Arc::clone(&sched);
        let o_low = Arc::clone(&order);
        let t_low = thread::spawn(move || {
            let _p = s_low.acquire(RenderPriority::Low, None).unwrap();
            o_low.lock().unwrap().push("low");
        });

        let wait_until = |pred: &dyn Fn() -> bool| {
            let deadline = std::time::Instant::now() + Duration::from_secs(2);
            while !pred() && std::time::Instant::now() < deadline {
                thread::sleep(Duration::from_millis(2));
            }
        };

        wait_until(&|| !sched.state.lock().unwrap().waiting.is_empty());

        let s_hi = Arc::clone(&sched);
        let o_hi = Arc::clone(&order);
        let t_hi = thread::spawn(move || {
            let _p = s_hi.acquire(RenderPriority::High, None).unwrap();
            o_hi.lock().unwrap().push("high");
        });

        wait_until(&|| sched.has_high_priority_waiter());
        assert!(sched.has_high_priority_waiter());
        drop(hold);

        t_low.join().unwrap();
        t_hi.join().unwrap();

        assert_eq!(*order.lock().unwrap(), vec!["high", "low"]);
    }

    #[test]
    fn cancelled_task_bails_without_entering() {
        let sched = PdfiumScheduler::new();
        let cancel = CancelToken::new();
        cancel.cancel();
        assert!(sched.acquire(RenderPriority::High, Some(&cancel)).is_none());
    }
}
