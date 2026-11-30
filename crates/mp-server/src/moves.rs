//! Moves and renames. Files are known by their path, so moving one publishes a deletion of the
//! old path and an addition of the new one. When both are in one change and the content is the
//! same, the pair is recorded as a move (`change_files.moved_from` / `moved_to`): a file's
//! history then continues through it, and its tags go with it.

use std::collections::{HashMap, HashSet};

use sqlx::PgConnection;
use uuid::Uuid;

use crate::error::ApiResult;

/// One path a change touches: its content before and after (None: not there).
pub struct Touch<'a> {
    pub path: &'a str,
    pub before: Option<&'a str>,
    pub after: Option<&'a str>,
    pub size: i64,
}

fn parent(p: &str) -> &str {
    p.rfind('/').map(|i| &p[..i]).unwrap_or("")
}

fn base(p: &str) -> &str {
    p.rsplit('/').next().unwrap_or(p)
}

/// Pair deleted paths with added paths of the same content: `(from, to)`. With several
/// candidates, the same file name (a move to another folder) wins over the same folder (a
/// rename), then path order. Empty files are never paired: they all look alike.
pub fn pair(touches: &[Touch]) -> Vec<(String, String)> {
    let mut adds: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut gone: Vec<(&str, &str)> = Vec::new();
    for t in touches {
        match (t.before, t.after) {
            (None, Some(h)) if t.size > 0 => adds.entry(h).or_default().push(t.path),
            (Some(h), None) => gone.push((t.path, h)),
            _ => {}
        }
    }
    gone.sort();
    for v in adds.values_mut() {
        v.sort();
    }
    let mut used: HashSet<&str> = HashSet::new();
    let mut out = Vec::new();
    for (from, h) in gone {
        let Some(cands) = adds.get(h) else { continue };
        let score = |to: &str| if base(to) == base(from) { 2 } else if parent(to) == parent(from) { 1 } else { 0 };
        let best = cands.iter().filter(|c| !used.contains(**c)).max_by(|a, b| score(a).cmp(&score(b)).then(b.cmp(a)));
        if let Some(to) = best {
            used.insert(to);
            out.push((from.to_string(), to.to_string()));
        }
    }
    out
}

/// Mark the pairs on a change's rows.
pub async fn record(db: &mut PgConnection, project: Uuid, change: i32, moves: &[(String, String)]) -> ApiResult<()> {
    for (from, to) in moves {
        sqlx::query("UPDATE change_files SET moved_to = $4 WHERE project_id = $1 AND change_number = $2 AND path = $3")
            .bind(project)
            .bind(change)
            .bind(from)
            .bind(to)
            .execute(&mut *db)
            .await?;
        sqlx::query("UPDATE change_files SET moved_from = $3 WHERE project_id = $1 AND change_number = $2 AND path = $4")
            .bind(project)
            .bind(change)
            .bind(from)
            .bind(to)
            .execute(&mut *db)
            .await?;
    }
    Ok(())
}

/// Is anything still at `path` (or, for a folder, inside it) on any branch of the project?
async fn live_anywhere(db: &mut PgConnection, project: Uuid, path: &str) -> ApiResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM tree_entries t JOIN branches b ON b.id = t.branch_id
           WHERE b.project_id = $1 AND t.file_hash IS NOT NULL AND (t.path = $2 OR t.path LIKE $3))",
    )
    .bind(project)
    .bind(path)
    .bind(format!("{}/%", like_escape(path)))
    .fetch_one(&mut *db)
    .await?)
}

fn like_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

/// Tags follow moved files. Call after the change's tree entries are written.
///
/// - A file's own tags go to its new path, replacing any left there by an earlier file of that
///   name (`fresh`; a publish). A merge or update only fills in a new path that has none, so tags
///   changed on the branch since are kept.
/// - A tag on a folder goes with the folder when everything in it moved, with the same layout,
///   into another folder (a folder rename or move). Moving some files out of a tagged folder
///   leaves them without its tag: they are no longer in it.
/// - A tag stays on the old path while some branch still has a file there (the move is on a
///   branch and not merged yet), and goes once nothing is left.
pub async fn carry_tags(db: &mut PgConnection, project: Uuid, branch: Uuid, moves: &[(String, String)], fresh: bool) -> ApiResult<usize> {
    if moves.is_empty() {
        return Ok(0);
    }
    let tagged: Vec<String> = sqlx::query_scalar("SELECT DISTINCT path FROM path_tags WHERE project_id = $1").bind(project).fetch_all(&mut *db).await?;
    let tagged: HashSet<String> = tagged.into_iter().collect();
    let mut carried = 0usize;
    let mut maybe_dead: Vec<String> = Vec::new();

    for (from, to) in moves {
        if !tagged.contains(from) {
            continue;
        }
        let has: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM path_tags WHERE project_id = $1 AND path = $2)").bind(project).bind(to).fetch_one(&mut *db).await?;
        if has && !fresh {
            maybe_dead.push(from.clone());
            continue;
        }
        if fresh {
            sqlx::query("DELETE FROM path_tags WHERE project_id = $1 AND path = $2").bind(project).bind(to).execute(&mut *db).await?;
        }
        copy_tags(db, project, from, to).await?;
        carried += 1;
        maybe_dead.push(from.clone());
    }

    // Folders: a tagged folder above a moved file, whose files all went into one other folder.
    let mut folders: Vec<&String> = tagged.iter().filter(|t| moves.iter().any(|(f, _)| f.starts_with(&format!("{t}/")))).collect();
    folders.sort();
    for t in folders {
        let prefix = format!("{t}/");
        let mut target: Option<String> = None;
        let mut consistent = true;
        for (from, to) in moves.iter().filter(|(f, _)| f.starts_with(&prefix)) {
            let rest = &from[prefix.len()..];
            let q = match to.strip_suffix(rest).and_then(|x| x.strip_suffix('/')) {
                Some(q) if !q.is_empty() && q != t && !q.starts_with(&prefix) => q.to_string(),
                _ => {
                    consistent = false;
                    break;
                }
            };
            if target.as_ref().is_some_and(|x| *x != q) {
                consistent = false;
                break;
            }
            target = Some(q);
        }
        let Some(q) = target.filter(|_| consistent) else { continue };
        // Everything in it moved on this branch: nothing is left inside.
        let left: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM tree_entries WHERE branch_id = $1 AND file_hash IS NOT NULL AND path LIKE $2)")
            .bind(branch)
            .bind(format!("{}%", like_escape(&prefix)))
            .fetch_one(&mut *db)
            .await?;
        if left {
            continue;
        }
        let has: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM path_tags WHERE project_id = $1 AND path = $2)").bind(project).bind(&q).fetch_one(&mut *db).await?;
        if !has || fresh {
            copy_tags(db, project, t, &q).await?;
            carried += 1;
        }
        maybe_dead.push(t.clone());
    }

    for old in maybe_dead {
        if !live_anywhere(db, project, &old).await? {
            sqlx::query("DELETE FROM path_tags WHERE project_id = $1 AND path = $2").bind(project).bind(&old).execute(&mut *db).await?;
        }
    }
    Ok(carried)
}

async fn copy_tags(db: &mut PgConnection, project: Uuid, from: &str, to: &str) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO path_tags (project_id, path, tag_id, created_by, created_at)
         SELECT project_id, $3, tag_id, created_by, created_at FROM path_tags WHERE project_id = $1 AND path = $2
         ON CONFLICT DO NOTHING",
    )
    .bind(project)
    .bind(from)
    .bind(to)
    .execute(&mut *db)
    .await?;
    Ok(())
}

/// The paths a file had, newest first: `(path, before)`, where `before` limits that path's
/// history to changes before the file moved away from it (i32::MAX for the current path).
pub async fn lineage(db: &mut PgConnection, project: Uuid, path: &str) -> ApiResult<Vec<(String, i32)>> {
    let mut out = vec![(path.to_string(), i32::MAX)];
    let mut seen: HashSet<(String, i32)> = HashSet::new();
    let mut i = 0;
    while i < out.len() && out.len() < 30 {
        let (p, before) = out[i].clone();
        i += 1;
        if !seen.insert((p.clone(), before)) {
            continue;
        }
        // Where this path's file came from: the earliest move into it per source (a move on a
        // branch is recorded again when merged).
        let rows: Vec<(String, i32)> = sqlx::query_as(
            "SELECT moved_from, MIN(change_number) FROM change_files
             WHERE project_id = $1 AND path = $2 AND change_number < $3 AND moved_from IS NOT NULL GROUP BY moved_from ORDER BY 2 DESC",
        )
        .bind(project)
        .bind(&p)
        .bind(before)
        .fetch_all(&mut *db)
        .await?;
        for (from, n) in rows {
            if from != p && !out.iter().any(|(x, b)| *x == from && *b == n) {
                out.push((from, n));
            }
        }
    }
    Ok(out)
}

/// The path a file had when change `change` published it, following its moves.
pub async fn path_at(db: &mut PgConnection, project: Uuid, path: &str, change: i32) -> ApiResult<Option<String>> {
    for (p, before) in lineage(db, project, path).await? {
        if change >= before {
            continue;
        }
        let there: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM change_files WHERE project_id = $1 AND change_number = $2 AND path = $3)")
            .bind(project)
            .bind(change)
            .bind(&p)
            .fetch_one(&mut *db)
            .await?;
        if there {
            return Ok(Some(p));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t<'a>(path: &'a str, before: Option<&'a str>, after: Option<&'a str>) -> Touch<'a> {
        Touch { path, before, after, size: 10 }
    }

    #[test]
    fn rename_and_move() {
        let v = pair(&[t("a/x.png", Some("h1"), None), t("a/y.png", None, Some("h1")), t("b/z.mov", Some("h2"), None), t("c/z.mov", None, Some("h2"))]);
        assert_eq!(v, vec![("a/x.png".into(), "a/y.png".into()), ("b/z.mov".into(), "c/z.mov".into())]);
    }

    #[test]
    fn same_name_wins_then_folder() {
        let v = pair(&[t("a/x.png", Some("h"), None), t("a/q.png", None, Some("h")), t("b/x.png", None, Some("h"))]);
        assert_eq!(v, vec![("a/x.png".into(), "b/x.png".into())]);
        let v = pair(&[t("a/x.png", Some("h"), None), t("c/q.png", None, Some("h")), t("a/q.png", None, Some("h"))]);
        assert_eq!(v, vec![("a/x.png".into(), "a/q.png".into())]);
    }

    #[test]
    fn duplicates_pair_once_each() {
        let v = pair(&[t("a/1", Some("h"), None), t("a/2", Some("h"), None), t("b/1", None, Some("h")), t("b/2", None, Some("h"))]);
        assert_eq!(v, vec![("a/1".into(), "b/1".into()), ("a/2".into(), "b/2".into())]);
    }

    #[test]
    fn edits_and_empties_are_not_moves() {
        let v = pair(&[t("a", Some("h"), None), t("b", None, Some("other")), t("c", Some("h"), Some("h2"))]);
        assert!(v.is_empty());
        let e = [Touch { path: "x", before: Some("e"), after: None, size: 0 }, Touch { path: "y", before: None, after: Some("e"), size: 0 }];
        assert!(pair(&e).is_empty());
    }
}
