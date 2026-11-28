//! End-to-end engine tests against a real git repository and a fake Claude Code CLI.

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use cp_core::*;
use cp_engine::{Answer, AppState, Command, EngineHandle, NewTask};

fn git(dir: &Path, args: &[&str]) {
    let ok = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .status()
        .unwrap()
        .success();
    assert!(ok, "git {args:?} failed");
}

fn init_repo() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    git(p, &["init", "-q", "-b", "main"]);
    git(p, &["config", "user.email", "t@example.com"]);
    git(p, &["config", "user.name", "T"]);
    git(p, &["config", "commit.gpgsign", "false"]);
    std::fs::write(p.join("README.md"), "hi").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-q", "-m", "init"]);
    dir
}

fn wait_for(engine: &EngineHandle, what: &str, cond: impl Fn(&AppState) -> bool) {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(30) {
        if cond(&engine.state.read()) {
            return;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    let s = engine.state.read();
    let activity: Vec<_> = s.activity.iter().take(10).map(|a| a.message.clone()).collect();
    panic!(
        "timed out waiting for {what}; recent activity: {activity:#?}; tasks: {:#?}",
        s.tasks
    );
}

struct Fixture {
    engine: EngineHandle,
    repo_id: Id,
    _data: tempfile::TempDir,
    _repo: tempfile::TempDir,
}

fn setup(tweak: impl FnOnce(&mut Settings)) -> Fixture {
    let data = tempfile::tempdir().unwrap();
    let repo = init_repo();
    let engine = cp_engine::start(data.path().to_path_buf(), Arc::new(|| {})).unwrap();
    let mut settings = engine.state.read().settings.clone();
    settings.claude_path = env!("CARGO_BIN_EXE_cp-fake-claude").into();
    settings.notifications = false;
    settings.github_refresh_minutes = 0;
    tweak(&mut settings);
    engine.send(Command::UpdateSettings(settings));
    engine.send(Command::AddRepo {
        path: repo.path().to_path_buf(),
        project_id: None,
    });
    wait_for(&engine, "repo registration", |s| s.repos.len() == 1);
    let repo_id = engine.state.read().repos[0].id;
    Fixture {
        engine,
        repo_id,
        _data: data,
        _repo: repo,
    }
}

fn new_task(repo_id: Id, title: &str, description: &str) -> NewTask {
    NewTask {
        title: title.into(),
        description: description.into(),
        repo_id: Some(repo_id),
        workflow: Some("bug-fix".into()),
        priority: 1,
        source: TaskSource::Manual,
        source_number: None,
        source_url: None,
        approved: false,
        depends_on: vec![],
    }
}

fn task_status(s: &AppState, title: &str) -> Option<TaskStatus> {
    s.tasks.iter().find(|t| t.title == title).map(|t| t.status)
}

#[test]
fn task_runs_in_worktree_and_routes_questions_to_inbox() {
    let f = setup(|s| s.require_approval = false);
    f.engine
        .send(Command::CreateTask(new_task(f.repo_id, "Fix crash", "ASK first")));

    wait_for(&f.engine, "a pending question", |s| s.pending_questions().count() == 1);
    let (qid, choices) = {
        let s = f.engine.state.read();
        assert_eq!(task_status(&s, "Fix crash"), Some(TaskStatus::Blocked));
        let q = s.pending_questions().next().unwrap();
        (q.id, q.choices())
    };
    assert_eq!(choices[0].question, "Proceed?");
    f.engine.send(Command::Answer {
        question_id: qid,
        answer: Answer::Choices(vec![("Proceed?".into(), "Yes".into())]),
    });

    wait_for(&f.engine, "task completion", |s| {
        task_status(s, "Fix crash") == Some(TaskStatus::Completed)
    });
    let s = f.engine.state.read();
    let task = s.tasks.iter().find(|t| t.title == "Fix crash").unwrap();
    let branch = task.branch.clone().unwrap();
    assert!(branch.starts_with("cp/"), "works on its own branch, got {branch}");
    assert!(
        Path::new(task.worktree.as_ref().unwrap()).join("README.md").exists(),
        "isolated worktree exists"
    );
    assert_eq!(task.result.as_deref(), Some("all done"));

    let session = s.session(task.session_id.as_ref().unwrap()).unwrap();
    assert_eq!(session.status, SessionStatus::Ended);
    assert_eq!(session.model, "fake-model");
    assert!((session.cost_usd - 0.01).abs() < 1e-9);
    assert!(
        session.rules_used.iter().any(|r| r.name == "Git safety"),
        "rule versions are recorded"
    );
    assert!(session.instructions.contains(&branch), "rule templates are rendered");

    let transcript = &s.transcripts[&session.id];
    assert!(transcript.iter().any(|e| e.text.contains("Answer was Yes")));
    assert!(
        transcript
            .iter()
            .any(|e| e.kind == EntryKind::ToolUse && e.text == "Bash: cargo test")
    );
    assert_eq!(s.questions[0].status, QuestionStatus::Answered);
    assert!(
        s.segments
            .iter()
            .any(|g| g.session_id == session.id && g.state == SegmentState::Blocked)
    );
    assert!(
        s.segments
            .iter()
            .filter(|g| g.session_id == session.id)
            .all(|g| g.end.is_some())
    );
    assert!(
        s.activity
            .iter()
            .any(|a| a.kind == ActivityKind::Build && a.level == Level::Success)
    );
    assert!(s.git_audit.iter().any(|a| a.command.starts_with("git worktree add")));
}

#[test]
fn approval_failure_retry_and_duplicates() {
    let f = setup(|s| s.require_approval = true);
    f.engine
        .send(Command::CreateTask(new_task(f.repo_id, "Flaky", "FAIL please")));
    wait_for(&f.engine, "draft task", |s| {
        task_status(s, "Flaky") == Some(TaskStatus::Draft)
    });
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        f.engine.state.read().sessions.is_empty(),
        "unapproved tasks never start"
    );

    let id = f.engine.state.read().tasks[0].id;
    f.engine.send(Command::ApproveTask(id));
    wait_for(&f.engine, "task failure", |s| {
        task_status(s, "Flaky") == Some(TaskStatus::Failed)
    });
    assert_eq!(f.engine.state.read().tasks[0].error.as_deref(), Some("it broke"));

    f.engine.send(Command::RetryTask(id));
    wait_for(&f.engine, "second attempt", |s| {
        s.sessions.len() == 2 && !s.sessions[0].status.is_live()
    });
    {
        let s = f.engine.state.read();
        let t = &s.tasks[0];
        assert_eq!(t.attempts, 2);
        assert_eq!(s.sessions[0].cwd, s.sessions[1].cwd, "retry reuses the worktree");
    }
    f.engine
        .send(Command::LoadTranscript(f.engine.state.read().sessions[0].id.clone()));
    wait_for(&f.engine, "retry prompt mentions previous error", |s| {
        s.transcripts.get(&s.sessions[0].id).is_some_and(|t| {
            t.iter()
                .any(|e| e.kind == EntryKind::User && e.text.contains("it broke"))
        })
    });

    // Importing the same issue twice is refused while the first task is unfinished.
    let mut issue = new_task(f.repo_id, "#5 Bug", "");
    issue.source = TaskSource::Issue;
    issue.source_number = Some(5);
    f.engine.send(Command::CreateTask(issue.clone()));
    f.engine.send(Command::CreateTask(issue));
    wait_for(&f.engine, "duplicate warning", |s| {
        s.activity.iter().any(|a| a.message.contains("already tracked"))
    });
    assert_eq!(
        f.engine
            .state
            .read()
            .tasks
            .iter()
            .filter(|t| t.source_number == Some(5))
            .count(),
        1
    );
}

#[test]
fn respects_concurrency_limit_and_pause() {
    let f = setup(|s| {
        s.require_approval = false;
        s.max_concurrent = 1;
    });
    let mut a = new_task(f.repo_id, "A", "ASK");
    a.priority = 2;
    f.engine.send(Command::CreateTask(a));
    f.engine.send(Command::CreateTask(new_task(f.repo_id, "B", "HANG")));
    wait_for(&f.engine, "A blocked on its question", |s| {
        task_status(s, "A") == Some(TaskStatus::Blocked)
    });
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(
        task_status(&f.engine.state.read(), "B"),
        Some(TaskStatus::Queued),
        "only one agent at a time"
    );

    let qid = f.engine.state.read().pending_questions().next().unwrap().id;
    f.engine.send(Command::Answer {
        question_id: qid,
        answer: Answer::Deny("not now".into()),
    });
    wait_for(&f.engine, "B starts once A finishes", |s| {
        task_status(s, "B") == Some(TaskStatus::Running)
    });

    let b = f.engine.state.read().tasks.iter().find(|t| t.title == "B").unwrap().id;
    f.engine.send(Command::PauseTask(b));
    wait_for(&f.engine, "B paused", |s| {
        task_status(s, "B") == Some(TaskStatus::Paused)
    });
    let s = f.engine.state.read();
    assert!(s.live_sessions().next().is_none());
    assert_eq!(s.questions[0].answer.as_deref(), Some("Denied: not now"));
}
