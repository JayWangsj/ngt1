use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Observation {
    pub database: bool,
    pub application: bool,
    pub blocked: bool,
    pub error_code: String,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Recovery {
    None,
    Application,
    Full,
    Blocked,
}

pub struct Policy {
    last: Instant,
    failure_since: Option<Instant>,
    stable_since: Option<Instant>,
    failures: u32,
    successes: u32,
    confirming_recovery: bool,
    pub attempts: u32,
}

impl Policy {
    pub fn new(now: Instant) -> Self {
        Self {
            last: now,
            failure_since: None,
            stable_since: None,
            failures: 0,
            successes: 0,
            confirming_recovery: false,
            attempts: 0,
        }
    }
    pub fn observe(&mut self, value: &Observation, now: Instant) -> Recovery {
        if now.duration_since(self.last) > Duration::from_secs(15) {
            self.failure_since = None;
            self.stable_since = None;
            self.failures = 0;
            self.successes = 0;
        }
        self.last = now;
        if value.database && value.application && !value.blocked {
            self.successes += 1;
            self.stable_since.get_or_insert(now);
            if self.successes >= 2 {
                self.failures = 0;
                self.failure_since = None;
                self.confirming_recovery = false;
            }
            if now.duration_since(self.stable_since.unwrap()) >= Duration::from_secs(600) {
                self.attempts = 0;
            }
            return Recovery::None;
        }
        self.successes = 0;
        self.stable_since = None;
        self.failures += 1;
        let since = *self.failure_since.get_or_insert(now);
        if value.blocked || self.attempts >= 3 {
            return Recovery::Blocked;
        }
        if self.failures < 3 || now.duration_since(since) < Duration::from_secs(30) {
            return Recovery::None;
        }
        if value.database {
            Recovery::Application
        } else {
            Recovery::Full
        }
    }
    pub fn recovered(&mut self, now: Instant) {
        self.attempts += 1;
        self.last = now;
        self.failure_since = None;
        self.stable_since = None;
        self.failures = 0;
        self.successes = 0;
        self.confirming_recovery = true;
    }
    pub fn status(&self, value: &Observation) -> &'static str {
        if value.blocked || self.attempts >= 3 && self.failures > 0 {
            "blocked"
        } else if self.failures >= 2 {
            "reconnecting"
        } else if self.failures > 0 || self.confirming_recovery {
            "checking"
        } else {
            "healthy"
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn failed(database: bool) -> Observation {
        Observation {
            database,
            application: false,
            blocked: false,
            error_code: "ECONNREFUSED".into(),
        }
    }
    #[test]
    fn requires_persistent_failure_and_distinguishes_application() {
        for database in [true, false] {
            let now = Instant::now();
            let mut policy = Policy::new(now);
            for n in 0..6 {
                assert_eq!(
                    policy.observe(&failed(database), now + Duration::from_secs(n * 5)),
                    Recovery::None
                );
            }
            assert_eq!(
                policy.observe(&failed(database), now + Duration::from_secs(30)),
                if database {
                    Recovery::Application
                } else {
                    Recovery::Full
                }
            );
        }
    }
    #[test]
    fn suspend_does_not_count_as_failure_and_terminal_errors_never_restart() {
        let now = Instant::now();
        let mut policy = Policy::new(now);
        policy.observe(&failed(false), now);
        assert_eq!(
            policy.observe(&failed(false), now + Duration::from_secs(3600)),
            Recovery::None
        );
        let mut bad = failed(false);
        bad.blocked = true;
        assert_eq!(
            policy.observe(&bad, now + Duration::from_secs(3605)),
            Recovery::Blocked
        );
    }
    #[test]
    fn keeps_recovery_fenced_until_two_healthy_observations() {
        let now = Instant::now();
        let mut policy = Policy::new(now);
        policy.recovered(now);
        let healthy = Observation {
            database: true,
            application: true,
            ..Default::default()
        };
        policy.observe(&healthy, now);
        assert_eq!(policy.status(&healthy), "checking");
        policy.observe(&healthy, now + Duration::from_secs(5));
        assert_eq!(policy.status(&healthy), "healthy");
    }

    #[test]
    fn caps_recovery_and_resets_only_after_ten_healthy_minutes() {
        let now = Instant::now();
        let mut policy = Policy::new(now);
        for _ in 0..3 {
            policy.recovered(now);
        }
        assert_eq!(policy.observe(&failed(false), now), Recovery::Blocked);
        let healthy = Observation {
            database: true,
            application: true,
            ..Default::default()
        };
        for n in 0..120 {
            policy.observe(&healthy, now + Duration::from_secs(n * 5));
        }
        assert_eq!(policy.attempts, 3);
        policy.observe(&healthy, now + Duration::from_secs(600));
        assert_eq!(policy.attempts, 0);
    }
}
