//! Atomic admission shared by independent engines. P0 allows one active task.
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Debug, PartialEq)]
struct Owner {
    engine: String,
    task: String,
    serial: String,
}
static OWNER: OnceLock<Mutex<Option<Owner>>> = OnceLock::new();
fn owner() -> &'static Mutex<Option<Owner>> {
    OWNER.get_or_init(|| Mutex::new(None))
}

pub fn acquire(engine: &str, task: &str, serial: &str) -> Result<(), String> {
    let mut current = owner().lock().unwrap();
    if let Some(held) = current.as_ref() {
        return Err(held.engine.clone());
    }
    *current = Some(Owner {
        engine: engine.into(),
        task: task.into(),
        serial: serial.into(),
    });
    Ok(())
}
pub fn release(engine: &str, task: &str) {
    let mut current = owner().lock().unwrap();
    if current
        .as_ref()
        .is_some_and(|held| held.engine == engine && held.task == task)
    {
        *current = None;
    }
}
pub fn busy(serial: &str) -> Option<String> {
    owner()
        .lock()
        .unwrap()
        .as_ref()
        .filter(|held| held.serial == serial)
        .map(|held| held.engine.clone())
}

pub fn engine_active(engine: &str) -> bool {
    owner()
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|held| held.engine == engine)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independent_engines_share_only_admission_and_owner_scoped_release() {
        acquire("test-phone", "p1", "A").unwrap();
        assert_eq!(acquire("test-mobile", "m1", "A"), Err("test-phone".into()));
        assert_eq!(acquire("test-mobile", "m1", "B"), Err("test-phone".into()));
        release("test-mobile", "p1");
        assert_eq!(busy("A"), Some("test-phone".into()));
        assert_eq!(busy("B"), None);
        release("test-phone", "p1");
        acquire("test-mobile", "m1", "A").unwrap();
        release("test-phone", "p1");
        assert_eq!(busy("A"), Some("test-mobile".into()));
        release("test-mobile", "m1");
        let workers: Vec<_> = (0..16)
            .map(|index| {
                std::thread::spawn(move || {
                    let id = format!("race-{index}");
                    acquire("test-race", &id, "A").ok().map(|_| id)
                })
            })
            .collect();
        let winners: Vec<_> = workers
            .into_iter()
            .filter_map(|worker| worker.join().unwrap())
            .collect();
        assert_eq!(winners.len(), 1);
        release("test-race", &winners[0]);
        assert_eq!(busy("A"), None);
    }
}
