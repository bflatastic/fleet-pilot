//! Task queue rules: ordering, dependency checks, duplicate prevention and status transitions.

use std::collections::{HashMap, HashSet};

use crate::{Id, Task, TaskSource, TaskStatus};

/// Queue order: higher priority first, then manual position, then age.
pub fn queue_order(a: &Task, b: &Task) -> std::cmp::Ordering {
    b.priority
        .cmp(&a.priority)
        .then(a.position.cmp(&b.position))
        .then(a.created_at.cmp(&b.created_at))
        .then(a.id.cmp(&b.id))
}

/// Ids of unfinished dependencies of `task_id`. `deps` holds `(task, depends_on)` pairs.
pub fn open_dependencies(task_id: Id, deps: &[(Id, Id)], tasks: &[Task]) -> Vec<Id> {
    let status: HashMap<Id, TaskStatus> = tasks.iter().map(|t| (t.id, t.status)).collect();
    deps.iter()
        .filter(|(t, _)| *t == task_id)
        .filter(|(_, d)| status.get(d) != Some(&TaskStatus::Completed))
        .map(|(_, d)| *d)
        .collect()
}

/// Picks the next task to start, or `None` when nothing is runnable or there is no free slot.
///
/// `busy_sessions` are sessions that are live right now; a task pinned to one of them waits.
pub fn next_runnable<'a>(
    tasks: &'a [Task],
    deps: &[(Id, Id)],
    running: usize,
    max_concurrent: usize,
    busy_sessions: &HashSet<String>,
) -> Option<&'a Task> {
    if running >= max_concurrent {
        return None;
    }
    let mut candidates: Vec<&Task> = tasks
        .iter()
        .filter(|t| t.status == TaskStatus::Queued)
        .filter(|t| t.assigned_session.as_ref().is_none_or(|s| !busy_sessions.contains(s)))
        .filter(|t| open_dependencies(t.id, deps, tasks).is_empty())
        .collect();
    candidates.sort_by(|a, b| queue_order(a, b));
    candidates.into_iter().next()
}

/// True if adding `task -> depends_on` would create a cycle (including self-dependency).
pub fn would_cycle(deps: &[(Id, Id)], task: Id, depends_on: Id) -> bool {
    if task == depends_on {
        return true;
    }
    // Walk from `depends_on` along existing edges; reaching `task` means a cycle.
    let mut stack = vec![depends_on];
    let mut seen = HashSet::new();
    while let Some(cur) = stack.pop() {
        if cur == task {
            return true;
        }
        if seen.insert(cur) {
            stack.extend(deps.iter().filter(|(t, _)| *t == cur).map(|(_, d)| *d));
        }
    }
    false
}

/// An unfinished task already tracking the same GitHub issue/PR in the same repo.
pub fn find_duplicate(tasks: &[Task], repo_id: Option<Id>, source: TaskSource, number: Option<i64>) -> Option<&Task> {
    if source == TaskSource::Manual || number.is_none() {
        return None;
    }
    tasks
        .iter()
        .find(|t| !t.status.is_terminal() && t.repo_id == repo_id && t.source == source && t.source_number == number)
}

/// Allowed manual/automatic status transitions. Keeps the queue consistent (e.g. no
/// re-running a cancelled task without an explicit retry).
pub fn can_transition(from: TaskStatus, to: TaskStatus) -> bool {
    use TaskStatus::*;
    if from == to {
        return false;
    }
    match (from, to) {
        (Draft, Queued | Cancelled) => true,
        (Queued, Running | Paused | Cancelled | Draft) => true,
        (Running, Blocked | Paused | Completed | Failed | Cancelled | Queued) => true,
        (Blocked, Running | Paused | Failed | Cancelled | Completed) => true,
        (Paused, Queued | Cancelled) => true,
        // Retry / re-open.
        (Failed | Cancelled | Completed, Queued | Draft) => true,
        _ => false,
    }
}

/// Moves `id` to `new_index` inside `order` (a queue snapshot) and returns `(id, position)`
/// pairs for every task whose position changed.
pub fn reorder(order: &[(Id, i64)], id: Id, new_index: usize) -> Vec<(Id, i64)> {
    let mut ids: Vec<Id> = order.iter().map(|(i, _)| *i).collect();
    let Some(cur) = ids.iter().position(|i| *i == id) else {
        return Vec::new();
    };
    let item = ids.remove(cur);
    ids.insert(new_index.min(ids.len()), item);
    let old: HashMap<Id, i64> = order.iter().copied().collect();
    ids.iter()
        .enumerate()
        .map(|(idx, i)| (*i, (idx as i64 + 1) * 10))
        .filter(|(i, p)| old.get(i) != Some(p))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(id: Id, status: TaskStatus, priority: i32, position: i64) -> Task {
        let mut t = Task::new(format!("t{id}"), Some(1));
        t.id = id;
        t.status = status;
        t.priority = priority;
        t.position = position;
        t
    }

    #[test]
    fn picks_highest_priority_then_position() {
        let tasks = vec![
            task(1, TaskStatus::Queued, 1, 10),
            task(2, TaskStatus::Queued, 2, 30),
            task(3, TaskStatus::Queued, 2, 20),
            task(4, TaskStatus::Draft, 3, 0),
        ];
        let next = next_runnable(&tasks, &[], 0, 2, &HashSet::new()).unwrap();
        assert_eq!(next.id, 3);
    }

    #[test]
    fn respects_concurrency_limit() {
        let tasks = vec![task(1, TaskStatus::Queued, 1, 10)];
        assert!(next_runnable(&tasks, &[], 2, 2, &HashSet::new()).is_none());
    }

    #[test]
    fn waits_for_dependencies() {
        let tasks = vec![task(1, TaskStatus::Queued, 3, 10), task(2, TaskStatus::Running, 1, 20)];
        let deps = [(1, 2)];
        assert!(next_runnable(&tasks, &deps, 0, 2, &HashSet::new()).is_none());
        assert_eq!(open_dependencies(1, &deps, &tasks), vec![2]);

        let tasks = vec![
            task(1, TaskStatus::Queued, 3, 10),
            task(2, TaskStatus::Completed, 1, 20),
        ];
        assert_eq!(next_runnable(&tasks, &deps, 0, 2, &HashSet::new()).unwrap().id, 1);
    }

    #[test]
    fn pinned_task_waits_for_busy_session() {
        let mut t = task(1, TaskStatus::Queued, 1, 10);
        t.assigned_session = Some("s1".into());
        let tasks = vec![t];
        let busy: HashSet<String> = ["s1".to_string()].into();
        assert!(next_runnable(&tasks, &[], 0, 2, &busy).is_none());
        assert!(next_runnable(&tasks, &[], 0, 2, &HashSet::new()).is_some());
    }

    #[test]
    fn detects_cycles() {
        let deps = [(1, 2), (2, 3)];
        assert!(would_cycle(&deps, 3, 1));
        assert!(would_cycle(&deps, 1, 1));
        assert!(!would_cycle(&deps, 1, 3));
        assert!(!would_cycle(&deps, 4, 1));
    }

    #[test]
    fn duplicate_detection_ignores_finished() {
        let mut a = task(1, TaskStatus::Queued, 1, 10);
        a.source = TaskSource::Issue;
        a.source_number = Some(7);
        let tasks = vec![a.clone()];
        assert!(find_duplicate(&tasks, Some(1), TaskSource::Issue, Some(7)).is_some());
        assert!(find_duplicate(&tasks, Some(2), TaskSource::Issue, Some(7)).is_none());
        assert!(find_duplicate(&tasks, Some(1), TaskSource::PullRequest, Some(7)).is_none());
        a.status = TaskStatus::Completed;
        assert!(find_duplicate(&[a], Some(1), TaskSource::Issue, Some(7)).is_none());
    }

    #[test]
    fn transitions() {
        assert!(can_transition(TaskStatus::Draft, TaskStatus::Queued));
        assert!(!can_transition(TaskStatus::Draft, TaskStatus::Running));
        assert!(can_transition(TaskStatus::Failed, TaskStatus::Queued));
        assert!(!can_transition(TaskStatus::Completed, TaskStatus::Running));
    }

    #[test]
    fn reorder_moves_and_renumbers() {
        let order = [(1, 10), (2, 20), (3, 30)];
        let changed = reorder(&order, 3, 0);
        assert_eq!(changed, vec![(3, 10), (1, 20), (2, 30)]);
        assert!(reorder(&order, 9, 0).is_empty());
        assert!(reorder(&order, 1, 0).is_empty());
    }
}
