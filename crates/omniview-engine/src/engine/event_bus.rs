use omniview_core::{DomainEvent, DomainEventSubscriber};
use std::sync::{Arc, RwLock};

/// In-process domain event bus decoupling microkernel state transitions from downstream contexts
/// (FTS5 indexer, Sync OpLog, AI vector indexer).
#[derive(Default)]
pub struct DomainEventBus {
    subscribers: RwLock<Vec<Arc<dyn DomainEventSubscriber>>>,
}

impl DomainEventBus {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn subscribe(&self, subscriber: Arc<dyn DomainEventSubscriber>) {
        let mut guard = self
            .subscribers
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.push(subscriber);
    }

    pub fn publish(&self, event: &DomainEvent) {
        let snapshot: Vec<Arc<dyn DomainEventSubscriber>> = {
            let guard = self
                .subscribers
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.clone()
        };
        for sub in snapshot {
            sub.on_event(event);
        }
    }
}
