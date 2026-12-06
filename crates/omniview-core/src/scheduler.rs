use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};

/// 3-tier priority levels for the microkernel's bounded background worker pool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum WorkPriority {
    High = 0,
    Normal = 1,
    Low = 2,
}

type Job = Box<dyn FnOnce() + Send + 'static>;

#[derive(Default)]
struct QueueState {
    queues: [VecDeque<Job>; 3],
    shutdown: bool,
}

impl QueueState {
    fn pop_next(&mut self) -> Option<Job> {
        for q in &mut self.queues {
            if let Some(job) = q.pop_front() {
                return Some(job);
            }
        }
        None
    }

    fn is_empty(&self) -> bool {
        self.queues.iter().all(VecDeque::is_empty)
    }
}

struct SharedPool {
    state: Mutex<QueueState>,
    cvar: Condvar,
}

/// Zero-dependency bounded priority thread pool replacing unbounded `std::thread::spawn` calls.
pub struct WorkScheduler {
    shared: Arc<SharedPool>,
    workers: Mutex<Vec<JoinHandle<()>>>,
}

impl WorkScheduler {
    pub fn new(worker_count: usize) -> Self {
        let count = worker_count.max(1);
        let shared = Arc::new(SharedPool {
            state: Mutex::new(QueueState::default()),
            cvar: Condvar::new(),
        });
        let mut handles = Vec::with_capacity(count);
        for idx in 0..count {
            let shared_ref = Arc::clone(&shared);
            let builder = thread::Builder::new().name(format!("omniview-worker-{idx}"));
            let handle = builder
                .spawn(move || loop {
                    let job = {
                        let mut guard = shared_ref.state.lock().unwrap_or_else(|p| p.into_inner());
                        while guard.is_empty() && !guard.shutdown {
                            guard = shared_ref
                                .cvar
                                .wait(guard)
                                .unwrap_or_else(|p| p.into_inner());
                        }
                        if guard.shutdown && guard.is_empty() {
                            return;
                        }
                        guard.pop_next()
                    };
                    if let Some(task) = job {
                        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(task));
                    }
                })
                .expect("spawn omniview worker thread");
            handles.push(handle);
        }
        Self {
            shared,
            workers: Mutex::new(handles),
        }
    }

    /// Enqueues a task at the requested priority; silently ignored if the scheduler is shutting down.
    pub fn submit<F>(&self, priority: WorkPriority, job: F)
    where
        F: FnOnce() + Send + 'static,
    {
        let mut guard = self.shared.state.lock().unwrap_or_else(|p| p.into_inner());
        if guard.shutdown {
            return;
        }
        guard.queues[priority as usize].push_back(Box::new(job));
        self.shared.cvar.notify_one();
    }

    /// Signals all workers to drain pending queues (or stop immediately when `drop_pending` is true)
    /// and joins all worker threads cleanly.
    pub fn shutdown(&self, drop_pending: bool) {
        {
            let mut guard = self.shared.state.lock().unwrap_or_else(|p| p.into_inner());
            if drop_pending {
                for q in &mut guard.queues {
                    q.clear();
                }
            }
            guard.shutdown = true;
            self.shared.cvar.notify_all();
        }
        let handles = {
            let mut guard = self.workers.lock().unwrap_or_else(|p| p.into_inner());
            std::mem::take(&mut *guard)
        };
        for handle in handles {
            let _ = handle.join();
        }
    }
}

impl Drop for WorkScheduler {
    fn drop(&mut self) {
        self.shutdown(true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;

    #[test]
    fn executes_higher_priority_jobs_before_lower_priority_jobs() {
        let scheduler = WorkScheduler::new(1);
        let gate = Arc::new(Barrier::new(2));
        let order = Arc::new(Mutex::new(Vec::<&'static str>::new()));

        let g_block = Arc::clone(&gate);
        scheduler.submit(WorkPriority::High, move || {
            g_block.wait();
        });

        let o_low = Arc::clone(&order);
        scheduler.submit(WorkPriority::Low, move || {
            o_low.lock().unwrap().push("low");
        });

        let o_norm = Arc::clone(&order);
        scheduler.submit(WorkPriority::Normal, move || {
            o_norm.lock().unwrap().push("normal");
        });

        let o_high = Arc::clone(&order);
        scheduler.submit(WorkPriority::High, move || {
            o_high.lock().unwrap().push("high");
        });

        gate.wait();
        scheduler.shutdown(false);
        assert_eq!(*order.lock().unwrap(), vec!["high", "normal", "low"]);
    }
}
