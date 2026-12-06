use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// Hybrid Logical Clock timestamp combining physical epoch ms, logical counter, and device id.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct HlcTimestamp {
    pub wall_ms: u64,
    pub counter: u16,
    pub device_id: String,
}

impl HlcTimestamp {
    /// Fixed-width canonical string representation (`<wall_ms_16>-<counter_5>-<device_id>`)
    /// so SQLite TEXT comparison preserves causal ordering.
    pub fn to_canonical(&self) -> String {
        format!(
            "{:016}-{:05}-{}",
            self.wall_ms, self.counter, self.device_id
        )
    }

    pub fn parse_canonical(raw: &str) -> Option<Self> {
        let mut parts = raw.splitn(3, '-');
        let wall_ms = parts.next()?.parse::<u64>().ok()?;
        let counter = parts.next()?.parse::<u16>().ok()?;
        let device_id = parts.next()?.to_string();
        if device_id.is_empty() {
            return None;
        }
        Some(Self {
            wall_ms,
            counter,
            device_id,
        })
    }
}

/// Thread-safe monotonic HLC generator resistant to physical clock regressions.
pub struct HlcClock {
    device_id: String,
    state: Mutex<(u64, u16)>,
}

impl HlcClock {
    pub fn new(device_id: impl Into<String>) -> Self {
        Self {
            device_id: device_id.into(),
            state: Mutex::new((0, 0)),
        }
    }

    pub fn now(&self) -> HlcTimestamp {
        let physical_ms = current_epoch_ms();
        self.tick_with_physical(physical_ms)
    }

    pub fn tick_with_physical(&self, physical_ms: u64) -> HlcTimestamp {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (last_wall, last_counter) = *guard;
        let (next_wall, next_counter) = if physical_ms > last_wall {
            (physical_ms, 0)
        } else {
            (last_wall, last_counter.saturating_add(1))
        };
        *guard = (next_wall, next_counter);
        HlcTimestamp {
            wall_ms: next_wall,
            counter: next_counter,
            device_id: self.device_id.clone(),
        }
    }

    pub fn observe(&self, remote: &HlcTimestamp) -> HlcTimestamp {
        let physical_ms = current_epoch_ms();
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (last_wall, last_counter) = *guard;
        let max_wall = physical_ms.max(last_wall).max(remote.wall_ms);
        let next_counter = if max_wall == last_wall && max_wall == remote.wall_ms {
            last_counter.max(remote.counter).saturating_add(1)
        } else if max_wall == last_wall {
            last_counter.saturating_add(1)
        } else if max_wall == remote.wall_ms {
            remote.counter.saturating_add(1)
        } else {
            0
        };
        *guard = (max_wall, next_counter);
        HlcTimestamp {
            wall_ms: max_wall,
            counter: next_counter,
            device_id: self.device_id.clone(),
        }
    }
}

pub fn current_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hlc_stays_monotonic_when_clock_jumps_backward() {
        let clock = HlcClock::new("dev-win-1");
        let t1 = clock.tick_with_physical(1_700_000_000_000);
        let t2 = clock.tick_with_physical(1_699_999_990_000);
        let t3 = clock.tick_with_physical(1_699_999_990_000);

        assert!(t2 > t1);
        assert!(t3 > t2);
        assert!(t2.to_canonical() > t1.to_canonical());
        assert!(t3.to_canonical() > t2.to_canonical());

        let parsed = HlcTimestamp::parse_canonical(&t3.to_canonical()).expect("parse canonical");
        assert_eq!(parsed, t3);
    }
}
