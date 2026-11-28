//! System and per-session resource sampling (CPU, memory) via `sysinfo`.
//!
//! Per-session numbers sum the Claude Code process and every descendant (shells, cargo,
//! rustc, test binaries), which is what actually loads the machine.

use std::collections::{HashMap, HashSet};

use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, RefreshKind, System};

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct ProcStat {
    /// Percent of one core summed over the tree (can exceed 100).
    pub cpu: f32,
    pub memory: u64,
    pub processes: usize,
}

#[derive(Debug, Clone, Default)]
pub struct Sample {
    /// Average over all cores, 0-100.
    pub cpu: f32,
    pub mem_used: u64,
    pub mem_total: u64,
    pub cores: usize,
    pub per_root: HashMap<u32, ProcStat>,
}

pub struct Monitor {
    sys: System,
}

impl Monitor {
    /// Fails only if the OS refuses system queries; callers then run without monitoring.
    pub fn new() -> Result<Self, String> {
        let mut sys = System::new_with_specifics(RefreshKind::nothing()).map_err(|e| e.to_string())?;
        sys.refresh_cpu_usage();
        Ok(Self { sys })
    }

    /// Samples system totals plus the process trees rooted at `roots`. Call every 1-3 s
    /// (CPU usage is measured between consecutive calls).
    pub fn sample(&mut self, roots: &[u32]) -> Sample {
        self.sys.refresh_cpu_usage();
        self.sys.refresh_memory();
        let mut per_root = HashMap::new();
        if !roots.is_empty() {
            self.sys.refresh_processes_specifics(
                ProcessesToUpdate::All,
                true,
                ProcessRefreshKind::nothing().with_cpu().with_memory(),
            );
            let procs: Vec<(u32, Option<u32>, f32, u64)> = self
                .sys
                .processes()
                .iter()
                .map(|(pid, p)| (pid.as_u32(), p.parent().map(Pid::as_u32), p.cpu_usage(), p.memory()))
                .collect();
            for &root in roots {
                per_root.insert(root, tree_stat(&procs, root));
            }
        }
        Sample {
            cpu: self.sys.global_cpu_usage(),
            mem_used: self.sys.used_memory(),
            mem_total: self.sys.total_memory(),
            cores: self.sys.cpus().len().max(1),
            per_root,
        }
    }
}

/// Sums `(pid, parent, cpu, memory)` over `root` and all its descendants.
pub fn tree_stat(procs: &[(u32, Option<u32>, f32, u64)], root: u32) -> ProcStat {
    let mut children: HashMap<u32, Vec<usize>> = HashMap::new();
    for (idx, (_, parent, _, _)) in procs.iter().enumerate() {
        if let Some(p) = parent {
            children.entry(*p).or_default().push(idx);
        }
    }
    let mut stat = ProcStat::default();
    let mut seen = HashSet::new();
    let mut stack: Vec<usize> = procs.iter().position(|p| p.0 == root).into_iter().collect();
    while let Some(idx) = stack.pop() {
        let (pid, _, cpu, mem) = procs[idx];
        // Windows reuses pids, so parent links can form cycles; `seen` guards against that.
        if !seen.insert(pid) {
            continue;
        }
        stat.cpu += cpu;
        stat.memory += mem;
        stat.processes += 1;
        if let Some(kids) = children.get(&pid) {
            stack.extend(kids);
        }
    }
    stat
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sums_descendants_only() {
        let procs = [
            (1, None, 1.0, 10),
            (2, Some(1), 2.0, 20),
            (3, Some(2), 3.0, 30),
            (4, None, 50.0, 500),
            (5, Some(4), 5.0, 5),
        ];
        let s = tree_stat(&procs, 1);
        assert_eq!(
            s,
            ProcStat {
                cpu: 6.0,
                memory: 60,
                processes: 3
            }
        );
        assert_eq!(tree_stat(&procs, 99), ProcStat::default());
    }

    #[test]
    fn survives_pid_cycles() {
        let procs = [(1, Some(2), 1.0, 1), (2, Some(1), 1.0, 1)];
        assert_eq!(tree_stat(&procs, 1).processes, 2);
    }

    #[test]
    fn samples_real_system() {
        let mut m = Monitor::new().unwrap();
        let s = m.sample(&[std::process::id()]);
        assert!(s.mem_total > 0);
        assert_eq!(
            s.per_root.get(&std::process::id()).map(|p| p.processes >= 1),
            Some(true)
        );
    }
}
