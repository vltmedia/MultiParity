//! Views: read-only projects made of files from other projects in the same organization.
//!
//! A view has one or more sources. Each picks files from a project's branch (its main branch
//! unless chosen): those inside a folder (subfolders included), matching the include patterns
//! (all when there are none), not matching the ignore patterns and, when a tag is chosen, tagged
//! with it (on the file or a folder above it). Without a tag, the patterns alone decide.
//!
//! The server keeps the view's Main branch in step: whenever a source changes it works out what
//! the view should hold and, if that differs, records it as a change on the view. Files are
//! stored by content, so this copies nothing unless a source keeps its data in another storage
//! location. Everything that reads a project (file lists, history, downloads, syncing, exports)
//! works on a view as it is; writing to one is refused in `access::project`.
//!
//! Patterns, relative to the source's folder, case-insensitive:
//! - `renders` or `*_final.mov`: a name, matched at any depth. A matching folder brings
//!   everything inside it.
//! - `edit/approved/` or `/cuts/*.mov`: a path from the folder (anything with a `/`).
//! - `**` crosses folders, `*` and `?` stay within one name.
//! - `re:<regular expression>`: matched against the whole path inside the folder.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Duration;

use globset::{GlobBuilder, GlobMatcher};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::branches::{lock_project, record_change_file, take_change_number, upsert_entry, Entry};
use crate::chunks::{self, ProjectStore};
use crate::error::{ApiError, ApiResult};
use crate::events;
use crate::AppState;

const MAX_SOURCES: usize = 20;
const MAX_PATTERNS: usize = 100;

/// One source of a view, as the API takes and gives it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SourceSpec {
    pub project: Uuid,
    /// The source's main branch when absent.
    #[serde(default)]
    pub branch: Option<Uuid>,
    /// Only what is inside this folder, subfolders included. Empty: the whole project.
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub include: Vec<String>,
    #[serde(default)]
    pub exclude: Vec<String>,
    /// Only files with this tag. Absent: no tag needed.
    #[serde(default)]
    pub tag: Option<Uuid>,
    /// Where the files go in the view. Empty: its top level.
    #[serde(default)]
    pub put_in: String,
}

pub enum Pattern {
    Glob(GlobMatcher),
    Re(regex::Regex),
}

impl Pattern {
    pub fn compile(raw: &str) -> Result<Pattern, String> {
        let t = raw.trim();
        if let Some(r) = t.strip_prefix("re:") {
            return regex::RegexBuilder::new(r.trim())
                .case_insensitive(true)
                .size_limit(1 << 20)
                .build()
                .map(Pattern::Re)
                .map_err(|_| format!("{t} is not a regular expression that can be used."));
        }
        let t = t.replace('\\', "/");
        let body = t.trim_matches('/');
        if body.is_empty() {
            return Err(format!("{t} matches nothing. Use a name, a path or re: and an expression."));
        }
        // A leading slash, or a slash inside, ties the pattern to the folder; a plain name is
        // looked for at any depth.
        let anchored = t.starts_with('/') || body.contains('/');
        let glob = if anchored { body.to_string() } else { format!("**/{body}") };
        GlobBuilder::new(&glob)
            .case_insensitive(true)
            .literal_separator(true)
            .build()
            .map(|g| Pattern::Glob(g.compile_matcher()))
            .map_err(|_| format!("{t} is not a pattern that can be used."))
    }

    /// Does `rel` (a file's path inside the source folder) match? A glob also matches when it
    /// names one of the folders the file is in.
    pub fn matches(&self, rel: &str) -> bool {
        match self {
            Pattern::Re(r) => r.is_match(rel),
            Pattern::Glob(g) => g.is_match(rel) || rel.match_indices('/').any(|(i, _)| g.is_match(&rel[..i])),
        }
    }
}

fn clean_folder(raw: &str, what: &str) -> ApiResult<String> {
    let t = raw.trim().trim_matches(|c| c == '/' || c == '\\');
    if t.is_empty() {
        return Ok(String::new());
    }
    mp_core::paths::normalize(t).ok_or_else(|| ApiError::invalid(format!("{raw} is not a folder {what} can use.")))
}

fn clean_patterns(list: &[String]) -> ApiResult<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for p in list.iter().map(|p| p.trim()).filter(|p| !p.is_empty()) {
        if p.len() > 300 {
            return Err(ApiError::invalid("Keep each pattern under 300 characters."));
        }
        Pattern::compile(p).map_err(ApiError::invalid)?;
        if !out.iter().any(|o| o == p) {
            out.push(p.to_string());
        }
    }
    if out.len() > MAX_PATTERNS {
        return Err(ApiError::invalid(format!("Use at most {MAX_PATTERNS} patterns in one list.")));
    }
    Ok(out)
}

/// Check and tidy what an admin sent: paths normalised, patterns compiled, empty ones dropped.
pub fn clean(specs: &[SourceSpec]) -> ApiResult<Vec<SourceSpec>> {
    if specs.is_empty() {
        return Err(ApiError::invalid("Choose at least one project for the view to show files from."));
    }
    if specs.len() > MAX_SOURCES {
        return Err(ApiError::invalid(format!("A view can show files from at most {MAX_SOURCES} sources.")));
    }
    specs
        .iter()
        .map(|s| {
            Ok(SourceSpec {
                project: s.project,
                branch: s.branch,
                folder: clean_folder(&s.folder, "the view")?,
                include: clean_patterns(&s.include)?,
                exclude: clean_patterns(&s.exclude)?,
                tag: s.tag,
                put_in: clean_folder(&s.put_in, "the view")?,
            })
        })
        .collect()
}

/// Sources must be projects (not views) of the view's organization.
pub async fn check_sources(db: &mut PgConnection, org: Uuid, view: Option<Uuid>, specs: &[SourceSpec]) -> ApiResult<()> {
    for s in specs {
        let r = sqlx::query("SELECT name, org_id, is_view FROM projects WHERE id = $1").bind(s.project).fetch_optional(&mut *db).await?.ok_or_else(|| ApiError::not_found("A project the view uses"))?;
        let name: String = r.get("name");
        if r.get::<Uuid, _>("org_id") != org {
            return Err(ApiError::invalid(format!("{name} belongs to another organization. A view shows files from its own organization's projects.")));
        }
        if r.get::<bool, _>("is_view") || Some(s.project) == view {
            return Err(ApiError::invalid(format!("{name} is a view. Point the view at the projects {name} shows files from instead.")));
        }
        if let Some(b) = s.branch {
            let ok: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM branches WHERE id = $1 AND project_id = $2)").bind(b).bind(s.project).fetch_one(&mut *db).await?;
            if !ok {
                return Err(ApiError::invalid(format!("That branch is not in {name}.")));
            }
        }
        if let Some(t) = s.tag {
            let ok: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM tags WHERE id = $1 AND org_id = $2 AND (project_id IS NULL OR project_id = $3))")
                .bind(t)
                .bind(org)
                .bind(s.project)
                .fetch_one(&mut *db)
                .await?;
            if !ok {
                return Err(ApiError::invalid(format!("The tag chosen for {name} no longer exists, or belongs to another project. Choose another tag, or No tag needed.")));
            }
        }
    }
    Ok(())
}

pub async fn load_specs(db: &mut PgConnection, view: Uuid) -> ApiResult<Vec<SourceSpec>> {
    let rows = sqlx::query("SELECT source_id, branch_id, folder, include, exclude, tag_id, put_in FROM view_sources WHERE view_id = $1 ORDER BY position")
        .bind(view)
        .fetch_all(&mut *db)
        .await?;
    Ok(rows
        .iter()
        .map(|r| SourceSpec {
            project: r.get("source_id"),
            branch: r.get("branch_id"),
            folder: r.get("folder"),
            include: r.get("include"),
            exclude: r.get("exclude"),
            tag: r.get("tag_id"),
            put_in: r.get("put_in"),
        })
        .collect())
}

pub async fn save_specs(db: &mut PgConnection, view: Uuid, specs: &[SourceSpec]) -> ApiResult<()> {
    sqlx::query("DELETE FROM view_sources WHERE view_id = $1").bind(view).execute(&mut *db).await?;
    for (i, s) in specs.iter().enumerate() {
        sqlx::query("INSERT INTO view_sources (view_id, position, source_id, branch_id, folder, include, exclude, tag_id, put_in) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)")
            .bind(view)
            .bind(i as i32)
            .bind(s.project)
            .bind(s.branch)
            .bind(&s.folder)
            .bind(&s.include)
            .bind(&s.exclude)
            .bind(s.tag)
            .bind(&s.put_in)
            .execute(&mut *db)
            .await?;
    }
    Ok(())
}

/// A file the view shows: its content, and where it comes from.
pub struct Picked {
    pub entry: Entry,
    pub source: usize,
    pub from: String,
}

pub struct Computed {
    /// By path in the view.
    pub files: BTreeMap<String, Picked>,
    /// Two sources putting a file at the same path: the first source wins.
    pub clashes: Vec<Value>,
    /// Sources that show nothing, and why.
    pub problems: Vec<String>,
    /// Each source's project name (index as in the specs).
    pub names: Vec<String>,
    /// Each source's project (index as in the specs), for reading its data.
    pub projects: Vec<Uuid>,
}

/// Work out what a view with these sources shows now.
pub async fn compute(db: &mut PgConnection, org: Uuid, specs: &[SourceSpec]) -> ApiResult<Computed> {
    let mut out = Computed { files: BTreeMap::new(), clashes: Vec::new(), problems: Vec::new(), names: Vec::new(), projects: Vec::new() };
    for (i, s) in specs.iter().enumerate() {
        out.projects.push(s.project);
        let Some(p) = sqlx::query("SELECT name, org_id, is_view FROM projects WHERE id = $1").bind(s.project).fetch_optional(&mut *db).await? else {
            out.names.push("A removed project".into());
            out.problems.push("A project this view showed files from no longer exists.".into());
            continue;
        };
        let name: String = p.get("name");
        out.names.push(name.clone());
        if p.get::<Uuid, _>("org_id") != org || p.get::<bool, _>("is_view") {
            out.problems.push(format!("{name} can no longer be shown here (it moved to another organization or became a view), so nothing from it is shown."));
            continue;
        }
        let branch: Option<Uuid> = match s.branch {
            Some(b) => sqlx::query_scalar("SELECT id FROM branches WHERE id = $1 AND project_id = $2").bind(b).bind(s.project).fetch_optional(&mut *db).await?,
            None => sqlx::query_scalar("SELECT id FROM branches WHERE project_id = $1 AND parent_id IS NULL ORDER BY created_at LIMIT 1").bind(s.project).fetch_optional(&mut *db).await?,
        };
        let Some(branch) = branch else {
            out.problems.push(format!("The branch this view follows in {name} is gone, so nothing from {name} is shown. Choose another branch."));
            continue;
        };
        let tagged: Option<Vec<String>> = match s.tag {
            None => None,
            Some(t) => {
                let ok: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM tags WHERE id = $1 AND org_id = $2 AND (project_id IS NULL OR project_id = $3))")
                    .bind(t)
                    .bind(org)
                    .bind(s.project)
                    .fetch_one(&mut *db)
                    .await?;
                if !ok {
                    out.problems.push(format!("The tag this view follows in {name} was deleted, so nothing from {name} is shown. Choose another tag, or no tag."));
                    continue;
                }
                Some(sqlx::query_scalar("SELECT path FROM path_tags WHERE project_id = $1 AND tag_id = $2").bind(s.project).bind(t).fetch_all(&mut *db).await?)
            }
        };
        let include: Vec<Pattern> = s.include.iter().filter_map(|p| Pattern::compile(p).ok()).collect();
        let exclude: Vec<Pattern> = s.exclude.iter().filter_map(|p| Pattern::compile(p).ok()).collect();
        let rows = sqlx::query(
            "SELECT path, file_hash, manifest_hash, size FROM tree_entries
             WHERE branch_id = $1 AND file_hash IS NOT NULL AND ($2 = '' OR left(path, length($2) + 1) = $2 || '/')
             ORDER BY path",
        )
        .bind(branch)
        .bind(&s.folder)
        .fetch_all(&mut *db)
        .await?;
        for r in rows {
            let path: String = r.get("path");
            let rel = if s.folder.is_empty() { path.as_str() } else { &path[s.folder.len() + 1..] };
            if let Some(tagged) = &tagged {
                if !tagged.iter().any(|tp| mp_core::paths::within(&path, tp)) {
                    continue;
                }
            }
            if !include.is_empty() && !include.iter().any(|p| p.matches(rel)) {
                continue;
            }
            if exclude.iter().any(|p| p.matches(rel)) {
                continue;
            }
            let target = if s.put_in.is_empty() { rel.to_string() } else { format!("{}/{rel}", s.put_in) };
            if let Some(have) = out.files.get(&target) {
                if out.clashes.len() < 100 {
                    out.clashes.push(json!({ "path": target, "shown_from": out.names[have.source], "left_out_from": name, "left_out_path": path }));
                }
                continue;
            }
            let entry = Entry { file_hash: r.get("file_hash"), manifest_hash: r.get("manifest_hash"), size: r.get("size") };
            out.files.insert(target, Picked { entry, source: i, from: path });
        }
    }
    Ok(out)
}

/// Why a view is being brought up to date, for its history.
#[derive(Debug, Clone, Default)]
pub struct Cause {
    pub actor: Option<Uuid>,
    pub message: String,
}

/// Bring a view up to date with its sources. Returns the change it recorded, if anything changed.
pub async fn refresh(s: &AppState, view: Uuid, cause: Cause) -> ApiResult<Option<i32>> {
    let mut tx = s.db.begin().await?;
    lock_project(&mut tx, view).await?;
    let Some(v) = sqlx::query("SELECT org_id, is_view, storage, storage_previous FROM projects WHERE id = $1").bind(view).fetch_optional(&mut *tx).await? else {
        return Ok(None);
    };
    if !v.get::<bool, _>("is_view") {
        return Ok(None);
    }
    let org: Uuid = v.get("org_id");
    let store = ProjectStore { current: v.get("storage"), previous: v.get("storage_previous") };
    let main: Uuid = sqlx::query_scalar("SELECT id FROM branches WHERE project_id = $1 AND parent_id IS NULL ORDER BY created_at LIMIT 1").bind(view).fetch_one(&mut *tx).await?;
    let specs = load_specs(&mut tx, view).await?;
    let computed = compute(&mut tx, org, &specs).await?;
    let mut problems = computed.problems.clone();

    let current: HashMap<String, Entry> = sqlx::query("SELECT path, file_hash, manifest_hash, size FROM tree_entries WHERE branch_id = $1 AND file_hash IS NOT NULL")
        .bind(main)
        .fetch_all(&mut *tx)
        .await?
        .iter()
        .map(|r| (r.get("path"), Entry { file_hash: r.get("file_hash"), manifest_hash: r.get("manifest_hash"), size: r.get("size") }))
        .collect();
    let mut changes: Vec<(String, Entry, &'static str, Option<usize>)> = Vec::new();
    for (path, pick) in &computed.files {
        match current.get(path) {
            Some(e) if e.file_hash == pick.entry.file_hash => {}
            Some(_) => changes.push((path.clone(), pick.entry.clone(), "edit", Some(pick.source))),
            None => changes.push((path.clone(), pick.entry.clone(), "add", Some(pick.source))),
        }
    }
    for path in current.keys().filter(|p| !computed.files.contains_key(*p)) {
        changes.push((path.clone(), Entry::default(), "delete", None));
    }

    // The view reads file data from its own storage location. Sources in the same location
    // need nothing; anything kept elsewhere is copied across.
    let manifests: Vec<String> = changes.iter().filter_map(|c| c.1.manifest_hash.clone()).collect();
    if !manifests.is_empty() {
        let rows = sqlx::query("SELECT hash, chunks FROM manifests WHERE hash = ANY($1)").bind(&manifests).fetch_all(&mut *tx).await?;
        let parts: HashMap<String, Vec<String>> = rows
            .iter()
            .map(|r| {
                let list: Vec<mp_core::ChunkRef> = serde_json::from_value(r.get("chunks")).unwrap_or_default();
                (r.get::<String, _>("hash"), list.into_iter().map(|c| c.hash).collect())
            })
            .collect();
        let mut all: Vec<String> = parts.values().flatten().cloned().collect();
        all.sort();
        all.dedup();
        let mut have = chunks::present(&mut tx, &store, &all).await?;
        let mut stores: HashMap<usize, ProjectStore> = HashMap::new();
        let mut keep = Vec::with_capacity(changes.len());
        for c in changes {
            let (Some(m), Some(src)) = (c.1.manifest_hash.clone(), c.3) else {
                keep.push(c);
                continue;
            };
            let need: Vec<String> = parts.get(&m).cloned().unwrap_or_default().into_iter().filter(|h| !have.contains(h)).collect();
            if !need.is_empty() {
                if !stores.contains_key(&src) {
                    stores.insert(src, ProjectStore::load(&mut tx, computed.projects[src]).await?);
                }
                let from = stores[&src].clone();
                for h in &need {
                    for loc in std::iter::once(&from.current).chain(from.previous.iter()) {
                        if *loc != store.current && chunks::copy(s, &mut tx, loc, &store.current, h).await? > 0 {
                            have.insert(h.clone());
                            break;
                        }
                    }
                }
            }
            if !parts.contains_key(&m) || need.iter().any(|h| !have.contains(h)) {
                if problems.len() < 50 {
                    problems.push(format!("{} is not shown: some of its file data is missing on the server.", c.0));
                }
                continue;
            }
            keep.push(c);
        }
        changes = keep;
    }

    sqlx::query("UPDATE projects SET view_checked_at = now(), view_problems = $2 WHERE id = $1").bind(view).bind(json!(problems)).execute(&mut *tx).await?;
    if changes.is_empty() {
        tx.commit().await?;
        return Ok(None);
    }
    let n = take_change_number(&mut tx, view).await?;
    let mut total = 0i64;
    for (path, e, op, _) in &changes {
        upsert_entry(&mut tx, main, path, e, n, None).await?;
        record_change_file(&mut tx, view, n, path, op, e).await?;
        total += e.size;
    }
    // Files moved in a source move in the view too, so their history follows.
    let touches: Vec<crate::moves::Touch> = changes
        .iter()
        .map(|(path, e, _, _)| crate::moves::Touch { path, before: current.get(path).and_then(|c| c.file_hash.as_deref()), after: e.file_hash.as_deref(), size: e.size })
        .collect();
    let moves = crate::moves::pair(&touches);
    crate::moves::record(&mut tx, view, n, &moves).await?;
    let message = if cause.message.is_empty() { "Brought up to date with its sources".to_string() } else { cause.message.clone() };
    sqlx::query("INSERT INTO changes (project_id, number, branch_id, author_id, message, kind, file_count, size) VALUES ($1,$2,$3,$4,$5,'publish',$6,$7)")
        .bind(view)
        .bind(n)
        .bind(main)
        .bind(cause.actor)
        .bind(&message)
        .bind(changes.len() as i32)
        .bind(total)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE branches SET head_change = $2 WHERE id = $1").bind(main).bind(n).execute(&mut *tx).await?;
    let ev = events::record(&mut *tx, Some(org), Some(view), cause.actor, "change.published", json!({ "number": n, "branch_id": main, "message": message, "files": changes.len(), "view": true })).await?;
    tx.commit().await?;
    events::publish_saved(&s.db, &s.events, ev).await;
    Ok(Some(n))
}

/// Keep views up to date for as long as the server runs: after anything happens in a source
/// project (a short pause gathers a burst into one update), and every ten minutes in case an
/// event was missed.
pub fn spawn(s: AppState) {
    let mut rx = s.events.subscribe();
    tokio::spawn(async move {
        let mut sweep = tokio::time::interval(Duration::from_secs(600));
        loop {
            let mut touched: HashMap<Uuid, Vec<crate::models::Event>> = HashMap::new();
            let mut all = false;
            let mut take = |r: Result<crate::models::Event, tokio::sync::broadcast::error::RecvError>, all: &mut bool| -> bool {
                match r {
                    Ok(e) => {
                        let quiet = ["claim.", "draft.", "checkpoint.", "auth.", "admin.user"].iter().any(|k| e.kind.starts_with(k));
                        if !quiet && e.data.get("view").is_none() {
                            if let Some(p) = e.project_id {
                                touched.entry(p).or_default().push(e);
                            }
                        }
                        true
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        *all = true;
                        true
                    }
                    Err(_) => false,
                }
            };
            tokio::select! {
                r = rx.recv() => if !take(r, &mut all) { return },
                _ = sweep.tick() => all = true,
            }
            let until = tokio::time::Instant::now() + Duration::from_millis(1500);
            while let Ok(r) = tokio::time::timeout_at(until, rx.recv()).await {
                if !take(r, &mut all) {
                    return;
                }
            }
            if let Err(e) = update_views(&s, touched, all).await {
                tracing::warn!(error = %e.message, "bringing views up to date");
            }
        }
    });
}

async fn update_views(s: &AppState, touched: HashMap<Uuid, Vec<crate::models::Event>>, all: bool) -> ApiResult<()> {
    let sources: Vec<Uuid> = touched.keys().copied().collect();
    let pairs: Vec<(Uuid, Uuid)> = if all {
        sqlx::query_as("SELECT DISTINCT v.view_id, v.source_id FROM view_sources v JOIN projects p ON p.id = v.view_id WHERE p.archived_at IS NULL").fetch_all(&s.db).await?
    } else if sources.is_empty() {
        return Ok(());
    } else {
        sqlx::query_as("SELECT DISTINCT v.view_id, v.source_id FROM view_sources v JOIN projects p ON p.id = v.view_id WHERE p.archived_at IS NULL AND v.source_id = ANY($1)")
            .bind(&sources)
            .fetch_all(&s.db)
            .await?
    };
    let mut by_view: BTreeMap<Uuid, HashSet<Uuid>> = BTreeMap::new();
    for (v, src) in pairs {
        by_view.entry(v).or_default().insert(src);
    }
    for (view, srcs) in by_view {
        // The history line: what happened in the sources, in order ("Rimefall: Colour pass").
        let mut evs: Vec<&crate::models::Event> = srcs.iter().filter_map(|p| touched.get(p)).flatten().collect();
        evs.sort_by_key(|e| e.id);
        let mut names: HashMap<Uuid, String> = HashMap::new();
        let mut said: Vec<(String, Vec<String>)> = Vec::new();
        for e in &evs {
            let Some(p) = e.project_id else { continue };
            if !names.contains_key(&p) {
                let n: Option<String> = sqlx::query_scalar("SELECT name FROM projects WHERE id = $1").bind(p).fetch_optional(&s.db).await?;
                names.insert(p, n.unwrap_or_default());
            }
            let what = e.data.get("message").and_then(Value::as_str).map(str::to_string).or_else(|| match e.kind.as_str() {
                "tag.applied" => e.data.get("tag").and_then(Value::as_str).map(|t| format!("Tagged {t}")),
                "tag.removed" => e.data.get("tag").and_then(Value::as_str).map(|t| format!("Took off {t}")),
                _ => None,
            });
            let name = names[&p].clone();
            match said.iter_mut().find(|(n, _)| *n == name) {
                Some((_, list)) => list.extend(what.filter(|w| !list.contains(w))),
                None => said.push((name, what.into_iter().collect())),
            }
        }
        let message = said
            .iter()
            .map(|(n, list)| match list.len() {
                0 => format!("Brought up to date with {n}"),
                1..=3 => format!("{n}: {}", list.join("; ")),
                k => format!("{n}: {}; and {} more", list[..3].join("; "), k - 3),
            })
            .collect::<Vec<_>>()
            .join(". ");
        // Whose change it was, when it was one person's.
        let mut actors = evs.iter().map(|e| e.actor.as_ref().map(|a| a.id));
        let first = actors.next().flatten();
        let actor = if first.is_some() && actors.all(|a| a == first) { first } else { None };
        let cause = Cause { actor, message };
        if let Err(e) = refresh(s, view, cause).await {
            tracing::warn!(%view, error = %e.message, "bringing a view up to date");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::Pattern;

    fn m(p: &str, path: &str) -> bool {
        Pattern::compile(p).unwrap().matches(path)
    }

    #[test]
    fn names_match_at_any_depth_and_bring_folders() {
        assert!(m("*.mov", "final/cut.MOV"));
        assert!(m("renders", "shots/renders/a.exr"));
        assert!(m("renders", "renders"));
        assert!(!m("renders", "shots/renders_old/a.exr"));
        assert!(m("*_approved", "edit/v3_approved/cut.mov"));
    }

    #[test]
    fn paths_are_tied_to_the_folder() {
        assert!(m("edit/approved/", "edit/approved/cut.mov"));
        assert!(m("/cuts/*.mov", "cuts/a.mov"));
        assert!(!m("/cuts/*.mov", "old/cuts/a.mov"));
        assert!(!m("cuts/*.mov", "cuts/deep/a.mov"));
        assert!(m("cuts/**/*.mov", "cuts/deep/a.mov"));
    }

    #[test]
    fn regular_expressions() {
        assert!(m(r"re:_v\d+\.mov$", "a/shot_v12.mov"));
        assert!(!m(r"re:^a/", "b/a/x"));
        assert!(Pattern::compile("re:(").is_err());
    }
}
