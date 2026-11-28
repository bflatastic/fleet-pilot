//! Composing layered rules (global → repository → workflow) into session instructions.

use std::collections::BTreeMap;

use crate::{Id, Rule, RuleRef, RuleScope};

pub type Vars = BTreeMap<String, String>;

/// Result of composing rules for one session.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Composed {
    pub text: String,
    pub used: Vec<RuleRef>,
}

/// Replaces `{{ name }}` placeholders with values from `vars`. Unknown placeholders are kept
/// verbatim so a typo is visible in the session's instructions instead of silently vanishing.
pub fn render(template: &str, vars: &Vars) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        match after.find("}}") {
            Some(end) => {
                let key = after[..end].trim();
                match vars.get(key) {
                    Some(v) => out.push_str(v),
                    None => out.push_str(&rest[start..start + 2 + end + 2]),
                }
                rest = &after[end + 2..];
            }
            None => {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

/// Rules that apply to a session in `repo_id` running `workflow`, in composition order.
pub fn applicable<'a>(rules: &'a [Rule], repo_id: Option<Id>, workflow: Option<&str>) -> Vec<&'a Rule> {
    let mut out: Vec<&Rule> = rules
        .iter()
        .filter(|r| r.enabled && !r.body.trim().is_empty())
        .filter(|r| match r.scope {
            RuleScope::Global => true,
            RuleScope::Repo => r.repo_id.is_some() && r.repo_id == repo_id,
            RuleScope::Workflow => r.workflow.is_some() && r.workflow.as_deref() == workflow,
        })
        .collect();
    let rank = |s: RuleScope| match s {
        RuleScope::Global => 0,
        RuleScope::Repo => 1,
        RuleScope::Workflow => 2,
    };
    out.sort_by(|a, b| {
        rank(a.scope)
            .cmp(&rank(b.scope))
            .then(a.position.cmp(&b.position))
            .then(a.id.cmp(&b.id))
    });
    out
}

/// Builds the Markdown appended to Claude Code's system prompt, recording rule versions used.
pub fn compose(rules: &[&Rule], vars: &Vars) -> Composed {
    let mut composed = Composed::default();
    if rules.is_empty() {
        return composed;
    }
    composed.text.push_str("# Craft Pilot directives\n\nThese directives come from the developer's rule set, ordered from general to specific. When two conflict, the more specific one wins.\n");
    let mut current: Option<RuleScope> = None;
    for rule in rules {
        if current != Some(rule.scope) {
            current = Some(rule.scope);
            let heading = match rule.scope {
                RuleScope::Global => "Global rules".to_string(),
                RuleScope::Repo => "Repository rules".to_string(),
                RuleScope::Workflow => {
                    format!("Workflow: {}", rule.workflow.as_deref().unwrap_or_default())
                }
            };
            composed.text.push_str(&format!("\n## {heading}\n"));
        }
        composed
            .text
            .push_str(&format!("\n### {}\n\n{}\n", rule.name, render(rule.body.trim(), vars)));
        composed.used.push(RuleRef {
            rule_id: rule.id,
            version: rule.version,
            name: rule.name.clone(),
        });
    }
    composed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(id: Id, scope: RuleScope, repo: Option<Id>, wf: Option<&str>, body: &str) -> Rule {
        Rule {
            id,
            scope,
            repo_id: repo,
            workflow: wf.map(Into::into),
            name: format!("r{id}"),
            enabled: true,
            position: id,
            version: 2,
            body: body.into(),
            updated_at: 0,
        }
    }

    #[test]
    fn render_replaces_known_keeps_unknown() {
        let vars: Vars = [("repo".to_string(), "craft".to_string())].into();
        assert_eq!(render("in {{ repo }} {{nope}} {{", &vars), "in craft {{nope}} {{");
        assert_eq!(render("no vars", &vars), "no vars");
    }

    #[test]
    fn applicable_filters_and_orders() {
        let rules = vec![
            rule(1, RuleScope::Workflow, None, Some("bug-fix"), "w"),
            rule(2, RuleScope::Repo, Some(5), None, "r5"),
            rule(3, RuleScope::Repo, Some(6), None, "r6"),
            rule(4, RuleScope::Global, None, None, "g"),
            rule(5, RuleScope::Global, None, None, "   "),
        ];
        let ids: Vec<Id> = applicable(&rules, Some(5), Some("bug-fix"))
            .iter()
            .map(|r| r.id)
            .collect();
        assert_eq!(ids, vec![4, 2, 1]);
        let ids: Vec<Id> = applicable(&rules, None, None).iter().map(|r| r.id).collect();
        assert_eq!(ids, vec![4]);
    }

    #[test]
    fn compose_records_versions() {
        let rules = [rule(4, RuleScope::Global, None, None, "Hello {{repo}}")];
        let refs: Vec<&Rule> = rules.iter().collect();
        let vars: Vars = [("repo".to_string(), "x".to_string())].into();
        let c = compose(&refs, &vars);
        assert!(c.text.contains("## Global rules"));
        assert!(c.text.contains("Hello x"));
        assert_eq!(
            c.used,
            vec![RuleRef {
                rule_id: 4,
                version: 2,
                name: "r4".into()
            }]
        );
        assert_eq!(compose(&[], &vars), Composed::default());
    }
}
