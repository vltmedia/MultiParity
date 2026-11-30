//! Making and changing views (Admin > Projects > New view). How a view picks its files is in
//! crate::views.

use axum::extract::{Path, State};
use axum::Json;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

use crate::access;
use crate::auth::CurrentUser;
use crate::error::{ApiError, ApiResult};
use crate::events;
use crate::util::slugify;
use crate::views::{self, Cause, SourceSpec};
use crate::AppState;

#[derive(Deserialize)]
pub struct CreateView {
    name: String,
    client: Option<Uuid>,
    production: Option<Uuid>,
    sources: Vec<SourceSpec>,
}

pub async fn create(State(s): State<AppState>, user: CurrentUser, Path(org): Path<Uuid>, Json(b): Json<CreateView>) -> ApiResult<Json<Value>> {
    access::org_admin(&s, &user, org).await?;
    let name = b.name.trim();
    if name.is_empty() {
        return Err(ApiError::invalid("Give the view a name."));
    }
    let specs = views::clean(&b.sources)?;
    let slug = slugify(name);
    let mut tx = s.db.begin().await?;
    views::check_sources(&mut tx, org, None, &specs).await?;
    // Keep the view's data where its first source keeps its own, so usually nothing is copied.
    let storage: String = sqlx::query_scalar("SELECT storage FROM projects WHERE id = $1").bind(specs[0].project).fetch_one(&mut *tx).await?;
    let pid: Uuid = sqlx::query_scalar("INSERT INTO projects (org_id, slug, name, storage, is_view) VALUES ($1,$2,$3,$4,TRUE) RETURNING id")
        .bind(org)
        .bind(&slug)
        .bind(name)
        .bind(&storage)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| match ApiError::from(e) {
            err if err.code == "conflict" => ApiError::conflict(format!("This organization already has a project called {slug}.")),
            err => err,
        })?;
    sqlx::query("INSERT INTO branches (project_id, name, protected, created_by) VALUES ($1,'Main',TRUE,$2)").bind(pid).bind(user.id).execute(&mut *tx).await?;
    if b.client.is_some() || b.production.is_some() {
        super::structure::place_project(&mut tx, org, pid, b.client, b.production).await?;
    }
    views::save_specs(&mut tx, pid, &specs).await?;
    let ev = events::record(&mut *tx, Some(org), Some(pid), Some(user.id), "project.created", json!({ "name": name, "view": true, "sources": specs.len() })).await?;
    tx.commit().await?;
    events::publish_saved(&s.db, &s.events, ev).await;
    views::refresh(&s, pid, Cause { actor: Some(user.id), message: "Made the view".into() }).await?;
    super::projects::project_detail(&s, &user, pid).await.map(Json)
}

/// The view's sources, with names for showing them, and anything it could not show.
pub async fn get(State(s): State<AppState>, user: CurrentUser, Path(p): Path<Uuid>) -> ApiResult<Json<Value>> {
    let org = view_admin(&s, &user, p).await?;
    let mut conn = s.db.acquire().await?;
    let specs = views::load_specs(&mut conn, p).await?;
    let r = sqlx::query("SELECT view_checked_at, view_problems FROM projects WHERE id = $1").bind(p).fetch_one(&mut *conn).await?;
    let mut sources = Vec::new();
    for sp in &specs {
        let name: Option<String> = sqlx::query_scalar("SELECT name FROM projects WHERE id = $1 AND org_id = $2").bind(sp.project).bind(org).fetch_optional(&mut *conn).await?;
        let branch: Option<String> = match sp.branch {
            Some(b) => sqlx::query_scalar("SELECT name FROM branches WHERE id = $1").bind(b).fetch_optional(&mut *conn).await?,
            None => None,
        };
        let tag: Option<String> = match sp.tag {
            Some(t) => sqlx::query_scalar("SELECT name FROM tags WHERE id = $1").bind(t).fetch_optional(&mut *conn).await?,
            None => None,
        };
        let mut v = serde_json::to_value(sp).unwrap_or_default();
        v["project_name"] = json!(name);
        v["branch_name"] = json!(branch);
        v["tag_name"] = json!(tag);
        sources.push(v);
    }
    Ok(Json(json!({
        "sources": sources,
        "checked_at": r.get::<Option<DateTime<Utc>>,_>("view_checked_at"),
        "problems": r.get::<Value,_>("view_problems"),
    })))
}

#[derive(Deserialize)]
pub struct UpdateView {
    sources: Vec<SourceSpec>,
}

pub async fn update(State(s): State<AppState>, user: CurrentUser, Path(p): Path<Uuid>, Json(b): Json<UpdateView>) -> ApiResult<Json<Value>> {
    let org = view_admin(&s, &user, p).await?;
    let specs = views::clean(&b.sources)?;
    let mut tx = s.db.begin().await?;
    views::check_sources(&mut tx, org, Some(p), &specs).await?;
    let before = views::load_specs(&mut tx, p).await?;
    views::save_specs(&mut tx, p, &specs).await?;
    let ev = events::record(&mut *tx, Some(org), Some(p), Some(user.id), "project.view_changed", json!({ "sources": specs.len(), "view": true })).await?;
    tx.commit().await?;
    events::publish_saved(&s.db, &s.events, ev).await;
    let change = if before != specs { views::refresh(&s, p, Cause { actor: Some(user.id), message: "Changed what the view shows".into() }).await? } else { None };
    let mut v = super::projects::project_detail(&s, &user, p).await?;
    v["view_change"] = json!(change);
    Ok(Json(v))
}

#[derive(Deserialize)]
pub struct PreviewBody {
    sources: Vec<SourceSpec>,
    /// The view being edited, if any (so it can't be one of its own sources).
    view: Option<Uuid>,
}

/// What a view with these sources would show, without saving anything.
pub async fn preview(State(s): State<AppState>, user: CurrentUser, Path(org): Path<Uuid>, Json(b): Json<PreviewBody>) -> ApiResult<Json<Value>> {
    access::org_admin(&s, &user, org).await?;
    let specs = views::clean(&b.sources)?;
    let mut conn = s.db.acquire().await?;
    views::check_sources(&mut conn, org, b.view, &specs).await?;
    let c = views::compute(&mut conn, org, &specs).await?;
    let mut per_source = vec![0usize; specs.len()];
    let mut total = 0i64;
    for f in c.files.values() {
        per_source[f.source] += 1;
        total += f.entry.size;
    }
    let files: Vec<Value> = c
        .files
        .iter()
        .take(300)
        .map(|(path, f)| json!({ "path": path, "size": f.entry.size, "source": f.source, "from": f.from, "kind": mp_core::kind::kind_of(path) }))
        .collect();
    Ok(Json(json!({
        "count": c.files.len(), "size": total, "per_source": per_source, "files": files,
        "clashes": c.clashes, "problems": c.problems, "names": c.names,
    })))
}

/// The view's organization, when `user` administers it and `p` is a view.
async fn view_admin(s: &AppState, user: &CurrentUser, p: Uuid) -> ApiResult<Uuid> {
    let r = sqlx::query("SELECT org_id, is_view FROM projects WHERE id = $1").bind(p).fetch_optional(&s.db).await?.ok_or_else(|| ApiError::not_found("That view"))?;
    let org: Uuid = r.get("org_id");
    access::org_admin(s, user, org).await?;
    if !r.get::<bool, _>("is_view") {
        return Err(ApiError::invalid("That project is not a view."));
    }
    Ok(org)
}
