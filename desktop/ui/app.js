// MultiParity desktop: the cross-account Projects page. Talks to the local daemon
// (embedded in the app) and to the app shell for folder pickers and server windows.
"use strict";

const tauri = window.__TAURI__ && window.__TAURI__.core;
// Opened in a browser for development or screenshots, ?daemon=<port> points at another daemon
// (the app itself always uses its own, and its security policy allows no other).
const DAEMON_PORT = (!tauri && /^\d{4,5}$/.test(new URLSearchParams(location.search).get("daemon") || "")) ? new URLSearchParams(location.search).get("daemon") : "18519";
const DAEMON = `http://127.0.0.1:${DAEMON_PORT}/local`;
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const human = (b) => {
  const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0; let v = Number(b) || 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return i === 0 ? `${v} B` : `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
};

const state = { accounts: [], groups: [], filter: "all", q: "", open: null, trees: {}, checked: {}, statuses: {} };

async function api(path, opts = {}) {
  // Long work started from here: show its progress straight away.
  if (opts.method === "POST" && /\/(get-latest|publish|connect|draft|export|run)$/.test(path) && typeof watchProgress === "function") watchProgress();
  const res = await fetch(DAEMON + path, { ...opts, headers: { "content-type": "application/json", ...(opts.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const err = new Error((body.error && body.error.message) || `The app answered ${res.status}.`);
    err.status = res.status;
    err.details = body.error && body.error.details;
    throw err;
  }
  return body;
}

async function invoke(cmd, args) {
  if (!tauri) return null;
  try { return await tauri.invoke(cmd, args); } catch (e) { alert(String(e)); return null; }
}


// ------------------------------------------------------------------ icons
// Icons come from icons.js (Lucide). File kinds are picked by extension; buttons, tabs, menus and
// filters get theirs from what they say, so every "Get latest" in the app looks the same and a new
// button with a known label needs no extra work.

const KINDS = [
  [/\.(png|jpe?g|tga|tiff?|exr|hdr|psd|kra|webp|gif|bmp|dds|ktx2?)$/i, "file-image"],
  [/\.(wav|mp3|ogg|flac|aiff?|bank|wem)$/i, "file-audio"],
  [/\.(mp4|mov|avi|mkv|webm|prores)$/i, "file-video"],
  [/\.(blend1?|fbx|obj|abc|usd[acz]?|gltf|glb|ma|mb|max|c4d|hip|ztl|spp|uasset|umap|prefab|unity)$/i, "file-box"],
  [/\.(zip|7z|rar|tar|gz|pak)$/i, "file-archive"],
  [/\.(cs|cpp|c|h|hpp|py|js|ts|rs|lua|gd|json|ya?ml|toml|ini|cfg|shader|hlsl|glsl)$/i, "file-code"],
  [/\.(md|txt|pdf|docx?|rtf|csv)$/i, "file-text"],
];
function kindIcon(path) {
  for (const [re, name] of KINDS) if (re.test(path)) return name;
  return "file";
}

const LABEL_ICONS = [
  ["Publish mine over theirs", "cloud-upload"], ["Keep theirs", "check"],
  ["Your work and checkpoints", "pencil-line"], ["Your work", "pencil-line"],
  ["Get latest", "cloud-download"], ["Publish", "cloud-upload"], ["Save checkpoint", "bookmark-plus"], ["Discard", "undo-2"],
  ["Rewind", "rotate-ccw"], ["Open on the web", "external-link"], ["Open project", "external-link"], ["Open", "external-link"],
  ["Move folder", "folder-input"], ["Save folder choices", "save"], ["Stop syncing", "x"], ["Sync to this computer", "folder-sync"],
  ["Sync this folder", "folder-sync"], ["Check the folder", "search"], ["Choose…", "folder-open"], ["Sign in", "log-in"],
  ["Sign out", "log-out"], ["Admin", "shield"], ["New branch", "git-branch"], ["Make branch", "git-branch"], ["Switch here", "arrow-right"],
  ["Merge", "git-merge"], ["Bring in", "git-pull-request-arrow"], ["Save a draft", "save"], ["Save draft", "save"], ["Pick up", "download"],
  ["Delete", "trash-2"], ["Claim", "lock"], ["Release", "lock-open"], ["Ask ", "hand"], ["Older versions", "history"],
  ["Show in folder", "folder-open"], ["Leave out of checkpoints", "bookmark"], ["Leave out", "bookmark"], ["Ignore", "x"], ["Put back", "rotate-ccw"],
  ["Save a copy", "copy"], ["Make latest", "check-check"], ["Restart to update", "refresh-cw"], ["Check for updates", "refresh-cw"],
  ["Show older changes", "history"], ["Space used", "hard-drive"],
  ["Export", "archive"], ["Plugins", "puzzle"], ["Look it up", "search"], ["Check for update", "refresh-cw"], ["Install", "download"], ["Update", "download"], ["Select all visible", "check-check"], ["Select all", "check-check"], ["Clear visible", "x"], ["Clear all", "x"], ["Show everything", "eye"],
  ["Projects", "folder-kanban"], ["Accounts", "user-round"], ["Files", "files"], ["History", "history"], ["Branches", "git-branch"], ["Drafts", "file-clock"],
  ["All", "layers"], ["On this computer", "hard-drive"], ["Not on this computer", "cloud-download"], ["Edited", "pencil-line"], ["Remove from this computer", "trash-2"], ["Refresh", "refresh-cw"], ["Copy link", "copy"], ["Claimed by me", "lock"], ["Views", "eye"], ["Choose folders", "folder-open"],
];
function iconForLabel(text) {
  for (const [label, name] of LABEL_ICONS) {
    if (label.endsWith(" ") ? text.startsWith(label) : text === label || text.startsWith(label + " ") || text.startsWith(label + "…") || text.startsWith(label + "(")) return name;
  }
  return null;
}
function decorate(root = document) {
  root.querySelectorAll("button.btn, .nav button, .tabs [role=tab], #filters button, #ctx li, button.link, .back").forEach((b) => {
    if (b.querySelector("svg.ic") || b.dataset.noicon !== undefined) return;
    const name = iconForLabel(b.textContent.trim());
    if (name) b.insertAdjacentHTML("afterbegin", icon(name));
  });
}
let decorating = 0;
new MutationObserver(() => { if (!decorating) decorating = requestAnimationFrame(() => { decorating = 0; decorate(); }); })
  .observe(document.body, { childList: true, subtree: true });


// ------------------------------------------------------------------ thumbnails
// A picture of a file: drawn by the daemon from the file in the folder (so unpublished edits show)
// or, for a version not on disk, the server's picture of it. Clicking one opens a large preview.
// Files with no picture (or not drawable) show their kind's icon.

const DRAWABLE = /\.(png|jpe?g|gif|webp|bmp|tga|tiff?|exr|hdr|blend)$/i;
function thumbHtml(wsId, path, hash, { onDisk = true } = {}) {
  const kind = kindIcon(path);
  if (!DRAWABLE.test(path) || (!hash && !onDisk)) return `<span class="th none">${icon(kind)}</span>`;
  const q = new URLSearchParams();
  // An older version is not the file on disk: only the server's picture of it will do.
  if (onDisk) q.set("path", path);
  if (hash) q.set("hash", hash);
  return `<button type="button" class="th" data-thumb="${esc(q.toString())}" data-tws="${esc(wsId)}" data-kind="${kind}" data-name="${esc(path.split("/").pop())}" title="Preview"><img src="${DAEMON}/workspaces/${encodeURIComponent(wsId)}/thumb?${q}" alt="" loading="lazy" decoding="async"></button>`;
}
// No picture after all: the kind's icon instead (error events do not bubble, so listen on capture).
document.addEventListener("error", (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.closest(".th")) return;
  // One more try first: a picture the server is still drawing, or a slow first answer.
  if (!img.dataset.retried) { img.dataset.retried = "1"; setTimeout(() => { img.src = img.src + "&again=1"; }, 900); return; }
  const b = img.closest(".th");
  b.replaceWith(Object.assign(document.createElement("span"), { className: "th none", innerHTML: icon(b.dataset.kind || "file") }));
}, true);
/** The large picture of a file in a folder (or, given only a hash, of a published version). */
function openPreview(wsId, path, hash, { onDisk = true } = {}) {
  const q = new URLSearchParams();
  if (onDisk && path) q.set("path", path);
  if (hash) q.set("hash", hash);
  showPreview(wsId, q.toString(), path.split("/").pop());
}
function showPreview(wsId, query, name) {
  const src = `${DAEMON}/workspaces/${encodeURIComponent(wsId)}/thumb?${query}&size=large`;
  dialog(`<h2>${esc(name)}</h2><div class="preview"><img src="${src}" alt="Preview of ${esc(name)}"></div>
    <div class="dlg-acts"><button class="btn pri" value="cancel">Done</button></div>`, async () => {});
  $("#dlg").classList.add("wide");
  $("#dlg").addEventListener("close", () => $("#dlg").classList.remove("wide"), { once: true });
}
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest(".th[data-thumb]");
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  showPreview(b.dataset.tws, b.dataset.thumb, b.dataset.name);
}, true);

// ------------------------------------------------------------------ admin
// Accounts that can administer something on their server get an Admin button, which opens that
// server's admin pages signed in.

state.admin = {};
async function loadAdmin() {
  await Promise.all(state.accounts.map(async (a) => {
    try { state.admin[a.id] = await api(`/accounts/${a.id}/admin`); } catch (_) { /* offline: leave as it was */ }
  }));
  const any = state.accounts.filter((a) => state.admin[a.id] && state.admin[a.id].admin);
  const nav = $(".nav [data-view=admin]");
  if (nav) nav.hidden = !any.length;
  renderAccounts();
}
function openAdmin(accountId) {
  const a = state.accounts.find((x) => x.id === accountId);
  if (!a) return;
  return invoke("open_server_page", { accountId, path: "/admin" }) ?? window.open(`${a.server}/admin`);
}

// ------------------------------------------------------------------ loading

async function load() {
  const conn = $("#conn");
  try {
    state.accounts = await api("/accounts");
    loadAdmin();
    conn.textContent = state.accounts.length ? "Connected" : "Not signed in yet";
    conn.classList.remove("bad");
  } catch (e) {
    conn.textContent = "The background service is starting…";
    conn.classList.add("bad");
    setTimeout(load, 1500);
    return;
  }
  if (!state.accounts.length) { showView("accounts"); renderAccounts(); renderProjects(); return; }
  try {
    state.groups = (await api("/projects")).accounts;
  } catch (e) {
    state.groups = [];
    $("#list").innerHTML = `<div class="empty"><b>Projects could not be loaded.</b>${esc(e.message)}</div>`;
  }
  renderAccounts();
  renderProjects();
  renderHere();
}

/** The sidebar list of projects synced to this computer, each opening its Your work view. */
function renderHere() {
  const items = [];
  for (const g of state.groups) for (const p of g.projects) for (const w of p.workspaces) {
    const st = state.statuses[w.id];
    const n = st ? st.new.length + st.edited.length + st.deleted.length : 0;
    items.push(`<button data-ws="${esc(w.id)}" ${window.work && work.wsId === w.id && $("#v-work").classList.contains("on") ? 'aria-current="page"' : ""}>
      ${icon("folder")}<span>${esc(p.project.name)}</span>${n ? `<b title="${n} unpublished">${n}</b>` : ""}</button>`);
  }
  $("#here").innerHTML = items.length ? `<h3>On this computer</h3>${items.join("")}` : "";
}

// ------------------------------------------------------------------ projects
// Three ways to see them (cards, a compact tree, a space map), sorted and filtered, with every
// account, organization and production folding away, and pinned projects on top. The choices
// are remembered on this computer.

const PREFS_KEY = "mp.projects";
const prefs = (() => {
  const base = { view: "cards", sort: "name", folded: [], pins: [] };
  try { return { ...base, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") }; } catch (_) { return base; }
})();
const folded = new Set(prefs.folded);
const pins = new Set(prefs.pins);
function savePrefs() {
  prefs.folded = [...folded];
  prefs.pins = [...pins];
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (_) {}
}
/** While searching, everything that matches shows, folded or not. */
const isFolded = (k) => !state.q.trim() && folded.has(k);

const PROJECT_SORTS = {
  name: () => 0,
  changed: (a, b) => String(b.p.project.last_change?.created_at || "").localeCompare(String(a.p.project.last_change?.created_at || "")),
  size: (a, b) => (b.p.project.size || 0) - (a.p.project.size || 0),
  claims: (a, b) => (b.p.project.claims || 0) - (a.p.project.claims || 0),
  here: (a, b) => Number(!!b.ws) - Number(!!a.ws),
};
const sortCmp = (a, b) => (PROJECT_SORTS[prefs.sort] || PROJECT_SORTS.name)(a, b) || a.p.project.name.localeCompare(b.p.project.name);
const rowKey = (r) => `${r.g.account.id}:${r.p.project.id}`;

function rows() {
  const q = state.q.trim().toLowerCase();
  const out = [];
  for (const g of state.groups) {
    for (const p of g.projects) {
      const ws = p.workspaces[0] || null;
      const st = ws ? state.statuses[ws.id] : null;
      const unpublished = st ? st.new.length + st.edited.length + st.deleted.length : 0;
      const text = `${p.project.name} ${p.project.org.name} ${p.project.client?.name || ""} ${p.project.production?.name || ""} ${ws ? ws.root : ""}`.toLowerCase();
      if (q && !text.includes(q)) continue;
      if (state.filter === "here" && !ws) continue;
      if (state.filter === "not" && ws) continue;
      if (state.filter === "mine" && !(p.project.my_claims > 0 || unpublished > 0)) continue;
      if (state.filter === "claimed" && !(p.project.my_claims > 0)) continue;
      if (state.filter === "views" && !p.project.is_view) continue;
      out.push({ g, p, ws, st, unpublished });
    }
  }
  return out;
}

/** Projects grouped by account and organization, each split into production bands. */
function grouped(list) {
  const groups = new Map();
  for (const r of list) {
    const key = `g:${r.g.account.id}|${r.p.project.org.id}`;
    if (!groups.has(key)) groups.set(key, { key, r, items: [] });
    groups.get(key).items.push(r);
  }
  return [...groups.values()].map((gr) => ({ ...gr, bands: bandsOf(gr.items).map((b) => ({ ...b, fold: `${gr.key}|${b.key || "all"}` })) }));
}

function totalsOf(items) {
  let size = 0, local = 0, here = 0;
  for (const r of items) { size += r.p.project.size || 0; if (r.ws) { here++; local += r.ws.local_bytes; } }
  return `${plural(items.length, "project")} · ${human(size)}${here ? ` · ${human(local)} here` : ""}`;
}

function foldBtn(key, label) {
  const shut = isFolded(key);
  return `<button class="fold" type="button" data-fold="${esc(key)}" aria-expanded="${!shut}">${icon(shut ? "chevron-right" : "chevron-down")}${label}</button>`;
}

function groupHead(gr) {
  const a = gr.r.g.account;
  return `<h2>${foldBtn(gr.key, `<b>${esc(gr.r.p.project.org.name)}</b>`)}<span>${esc(a.label || a.email)} · ${esc(a.server.replace(/^https?:\/\//, ""))}</span><em>${totalsOf(gr.items)}</em></h2>`;
}

function bandHead(band) {
  const c = band.client ? `<span class="b-client">${icon("briefcase")}${esc(band.client)}</span>` : "";
  const pr = band.production ? `<span class="b-prod">${icon("clapperboard")}${esc(band.production)}</span>` : "";
  const away = band.prodId ? allInProduction(band.accountId, band.prodId).filter((x) => !x.workspaces[0]).length : 0;
  const act = band.prodId
    ? (away ? `<button class="btn sm b-sync" data-pact="sync-prod" data-account="${esc(band.accountId)}" data-prod="${esc(band.prodId)}">Sync production…</button>` : `<span class="b-all">All on this computer</span>`)
    : "";
  const label = `${c}${c && pr ? `<span class="b-sep">›</span>` : ""}${pr}${!c && !pr ? `<span class="b-other">Other projects</span>` : ""}`;
  return `<div class="band">${foldBtn(band.fold, label)}<em>${totalsOf(band.items)}</em>${act}</div>`;
}

/** Every fold key on screen now, for Expand all / Collapse all. */
function foldKeys(list) {
  const keys = [];
  for (const gr of grouped(list.filter((r) => !pins.has(rowKey(r))))) { keys.push(gr.key); for (const b of gr.bands) if (b.key) keys.push(b.fold); }
  if (list.some((r) => pins.has(rowKey(r)))) keys.push("pinned");
  return keys;
}

function renderTools(all) {
  document.querySelectorAll("#pview button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.v === prefs.view)));
  $("#psort").value = prefs.sort;
  const keys = foldKeys(all);
  const anyOpen = keys.some((k) => !folded.has(k));
  const fb = $("#pfold");
  fb.hidden = prefs.view === "map" || !keys.length;
  fb.dataset.to = anyOpen ? "fold" : "open";
  fb.innerHTML = `${icon(anyOpen ? "chevrons-down-up" : "chevrons-up-down")}${anyOpen ? "Collapse all" : "Expand all"}`;
}

function renderProjects() {
  const list = $("#list");
  const all = rows();
  let local = 0, total = 0, here = 0;
  for (const g of state.groups) for (const p of g.projects) { const w = p.workspaces[0]; if (w) { here++; local += w.local_bytes; total += w.total_bytes; } }
  $("#totals").innerHTML = here ? `<strong>${human(local)}</strong>on this computer, from ${here} project${here > 1 ? "s" : ""}` : `<strong>Nothing yet</strong>Turn on a project to sync it here`;
  renderTools(all);
  if (!state.accounts.length) {
    list.innerHTML = `<div class="empty"><b>Add an account to see your projects.</b>Sign in under Accounts with your studio's server address.</div>`;
    return;
  }
  if (!all.length) {
    list.innerHTML = `<div class="empty"><b>No projects match.</b>Try another filter, or ask an admin to add you to a project.</div>`;
    return;
  }
  const errs = state.groups.filter((g) => g.error).map((g) => `<p class="acct-err">${esc(g.account.email)}: ${esc(g.error)}</p>`).join("");
  if (prefs.view === "map") { list.innerHTML = spaceMapHtml(all) + errs; return; }
  const tree = prefs.view === "tree";
  const row = (r, ctx) => (tree ? treeRow(r, ctx) : projectRow(r, ctx));
  const pinned = all.filter((r) => pins.has(rowKey(r))).sort(sortCmp);
  const rest = all.filter((r) => !pins.has(rowKey(r)));
  let html = "";
  if (pinned.length) {
    html += `<section class="group pinned"><h2>${foldBtn("pinned", `${icon("pin")}<b>Pinned</b>`)}<em>${totalsOf(pinned)}</em></h2>`;
    if (!isFolded("pinned")) html += wrap(tree, pinned.map((r) => row(r, { pinned: true, depth: 0 })).join(""));
    html += `</section>`;
  }
  for (const gr of grouped(rest)) {
    html += `<section class="group">${groupHead(gr)}`;
    if (!isFolded(gr.key)) {
      let inner = "";
      for (const band of gr.bands) {
        if (band.key) inner += tree ? `<div class="tband">${bandHead(band)}</div>` : bandHead(band);
        if (!band.key || !isFolded(band.fold)) inner += band.items.map((r) => row(r, { depth: band.key ? 1 : 0 })).join("");
      }
      html += wrap(tree, inner);
    }
    html += `</section>`;
  }
  list.innerHTML = html + errs;
}

const wrap = (tree, inner) => (tree ? `<div class="ptree">${inner}</div>` : inner);

/** Projects in bands by client and production (main project first), unfiled ones last.
 *  With nothing filed there is one band and no headings. */
function bandsOf(items) {
  const m = new Map();
  for (const it of items) {
    const pj = it.p.project;
    const key = pj.production ? `pr:${pj.production.id}` : pj.client ? `cl:${pj.client.id}` : "";
    if (!m.has(key)) m.set(key, { key, client: pj.client?.name, production: pj.production?.name, prodId: pj.production?.id, accountId: it.g.account.id, items: [] });
    m.get(key).items.push(it);
  }
  const bands = [...m.values()];
  for (const b of bands) b.items.sort((x, y) => Number(!!y.p.project.is_main) - Number(!!x.p.project.is_main) || sortCmp(x, y));
  bands.sort((a, b) => Number(!a.key) - Number(!b.key) || (a.client || "\uffff").localeCompare(b.client || "\uffff") || (a.production || "").localeCompare(b.production || ""));
  if (bands.length === 1 && !bands[0].key) return bands;
  return bands.map((b) => (b.key ? b : { ...b, key: "other" }));
}

function chipsOf({ p, st, unpublished }) {
  return [
    st && st.behind ? `<span class="chip newer">${st.behind} newer</span>` : "",
    unpublished ? `<span class="chip mine">${unpublished} unpublished</span>` : "",
    p.project.claims ? `<span class="chip claims">${icon("lock")}${p.project.claims} claimed</span>` : "",
    p.project.is_view ? `<span class="chip view">${icon("eye")}View</span>` : "",
  ].join("");
}

function pinBtn(key, name) {
  const on = pins.has(key);
  return `<button class="pinbtn ${on ? "on" : ""}" type="button" data-act="pin" aria-pressed="${on}" title="${on ? "Unpin" : "Pin to the top"}" aria-label="${on ? "Unpin" : "Pin"} ${esc(name)}">${icon(on ? "pin-off" : "pin")}</button>`;
}

/** Where a pinned project comes from, shown since it sits outside its group. */
const whereOf = (p, g) => [p.project.org.name, p.project.production?.name].filter(Boolean).join(" › ") + ` · ${hostOfServer(g.account.server)}`;
const hostOfServer = (s) => String(s).replace(/^https?:\/\//, "").replace(/\/+$/, "");

/** The compact tree's line for a project; opens into the same detail as a card. */
function treeRow(r, ctx = {}) {
  const { g, p, ws } = r;
  const key = rowKey(r);
  const open = state.open === key;
  const here = !ws ? `<span class="mute">Not here</span>` : ws.total_bytes && ws.local_bytes < ws.total_bytes ? `${human(ws.local_bytes)} here` : `<span class="okc">All here</span>`;
  return `<article class="proj trow ${open ? "open" : ""}" data-key="${esc(key)}" style="--d:${ctx.depth || 0}">
    <div class="row" data-act="toggle" tabindex="0" role="button" aria-expanded="${open}">
      <div class="tname">${icon(open ? "chevron-down" : "chevron-right")}${icon(p.project.is_view ? "eye" : "folder")}<strong>${esc(p.project.name)}</strong>${pinBtn(key, p.project.name)}
        ${ctx.pinned ? `<small>${esc(whereOf(p, g))}</small>` : ""}<span class="chips">${chipsOf(r)}</span></div>
      <div class="tcol">${human(p.project.size)}</div>
      <div class="tcol">${here}</div>
      <label class="switch" data-act="switch"><span role="switch" tabindex="0" aria-checked="${!!ws}" aria-label="Sync ${esc(p.project.name)} to this computer"></span></label>
    </div>
    ${open ? detail(g, p, ws) : ""}
  </article>`;
}

function projectRow(r, ctx = {}) {
  const { g, p, ws } = r;
  const key = rowKey(r);
  const open = state.open === key;
  const pct = ws && ws.total_bytes ? Math.round((ws.local_bytes / ws.total_bytes) * 100) : 0;
  const chips = chipsOf(r);
  return `<article class="proj ${open ? "open" : ""}" data-key="${esc(key)}">
    <div class="row" data-act="toggle" tabindex="0" role="button" aria-expanded="${open}">
      <div><strong>${esc(p.project.name)}${p.project.is_main ? ` <span class="chip main" title="The main project of ${esc(p.project.production?.name || "")}">Main</span>` : ""}${pinBtn(key, p.project.name)}</strong><small>${ctx.pinned ? `${esc(whereOf(p, g))} · ` : ""}Change ${p.project.head_change} · ${p.project.file_count} files · ${human(p.project.size)}</small></div>
      <div class="meter">${ws ? `<span>${human(ws.local_bytes)} of ${human(ws.total_bytes)} here</span><i><b style="width:${pct}%"></b></i>` : `<span>Not on this computer</span>`}</div>
      <div class="chips">${chips}</div>
      <label class="switch" data-act="switch"><span>${ws ? "Enabled" : "Disabled"}</span><span role="switch" tabindex="0" aria-checked="${!!ws}" aria-label="Sync ${esc(p.project.name)} to this computer"></span></label>
    </div>
    ${open ? detail(g, p, ws) : ""}
  </article>`;
}

/** Projects as blocks sized by what they hold on the server, in frames per organization. The
 *  part on this computer fills each block from the bottom. Clicking one opens it below. */
function spaceMapHtml(all) {
  const root = { name: "", path: "", size: 0, kids: new Map() };
  let empty = 0, here = 0, away = 0;
  for (const gr of grouped(all)) {
    const node = { name: gr.r.p.project.org.name, path: gr.key, size: 0, kids: new Map() };
    for (const r of gr.items) {
      const s = r.p.project.size || 0;
      if (!s) { empty++; continue; }
      node.kids.set(rowKey(r), { name: r.p.project.name, path: rowKey(r), size: s, r });
      node.size += s;
      if (r.ws) here += r.ws.local_bytes; else away += s;
    }
    if (node.size) { root.kids.set(gr.key, node); root.size += node.size; }
  }
  if (!root.size) return `<div class="empty"><b>Nothing to measure.</b>These projects have no files yet.</div>`;
  const pct = (v, t) => `${((v / t) * 100).toFixed(3)}%`;
  // Projects too small to read or click on the map are listed under it too.
  const small = [];
  const laid = tmLayout(root);
  const onMap = new Set(laid.filter((b) => b.node.r).map((b) => b.node.r));
  for (const gr of root.kids.values()) for (const k of gr.kids.values()) if (!onMap.has(k.r)) small.push(k.r);
  const blocks = laid.map((b) => {
    const style = `left:${pct(b.x, TM_W)};top:${pct(b.y, TM_H)};width:${pct(b.w, TM_W)};height:${pct(b.h, TM_H)}`;
    if (b.kind === "folder") return `<div class="tm-dir d${Math.min(b.depth, 3)}" style="${style}" title="${esc(b.node.name)} · ${human(b.node.size)}">${b.label ? `<span>${icon("building-2")}${esc(b.node.name)} <i>${human(b.node.size)}</i></span>` : ""}</div>`;
    if (b.kind === "more") return `<div class="tm-file more" style="${style}" title="${b.node.more} smaller projects · ${human(b.node.size)}"></div>`;
    if (b.w < 40 || b.h < 24) small.push(b.node.r);
    const r = b.node.r;
    const key = rowKey(r);
    const share = r.ws && r.ws.total_bytes ? Math.min(100, Math.round((r.ws.local_bytes / r.ws.total_bytes) * 100)) : 0;
    const where = r.ws ? `${human(r.ws.local_bytes)} here` : "not on this computer";
    const big = b.w > 120 && b.h > 40;
    return `<div class="tm-proj ${r.ws ? "here" : ""} ${state.open === key ? "sel" : ""}" style="${style}" data-mapkey="${esc(key)}" role="button" tabindex="0"
      title="${esc(r.p.project.name)} · ${human(b.node.size)} · ${where}" aria-label="${esc(r.p.project.name)}, ${human(b.node.size)}, ${where}"><b style="height:${share}%"></b>${big ? `<span>${esc(r.p.project.name)}<i>${human(b.node.size)} · ${r.ws ? `${share}% here` : "not here"}</i></span>` : ""}</div>`;
  }).join("");
  const sel = all.find((r) => rowKey(r) === state.open);
  return `<div class="pmap"><div class="tmap" role="group" aria-label="Space map of your projects">${blocks}</div>
    <ul class="tm-legend"><li><i class="here"></i>On this computer <b>${human(here)}</b></li><li><i></i>Not on this computer <b>${human(away)}</b></li>${empty ? `<li>${plural(empty, "empty project")} not shown</li>` : ""}</ul>
    ${small.length ? `<div class="tm-small"><span>Too small to see:</span>${small.sort(sortCmp).map((r) => `<button type="button" class="${r.ws ? "here" : ""} ${state.open === rowKey(r) ? "sel" : ""}" data-mapkey="${esc(rowKey(r))}">${esc(r.p.project.name)} <i>${human(r.p.project.size)}</i></button>`).join("")}</div>` : ""}
    ${sel ? projectRow(sel, { pinned: true }) : `<p class="note">Click a project to see it here: sync it, choose its folders, or remove it to free space.</p>`}</div>`;
}

function detail(g, p, ws) {
  if (!ws) {
    return `<div class="detail"><div><h3>Not on this computer</h3><p class="note">Turn it on to choose a folder. If the folder already has files from this project, they are kept and matched, never deleted.</p></div>
      <div class="side-acts"><button class="btn pri" data-act="connect">Sync to this computer</button><button class="btn" data-act="web">Open on the web</button><button class="btn" data-act="share" title="A link that opens this project in someone's MultiParity app">Copy link</button></div></div>`;
  }
  const tree = state.trees[ws.id];
  return `<div class="detail">
    <div><h3>Folders on this computer</h3>${tree ? treeHtml(ws.id, tree) : `<p class="note">Loading folders…</p>`}
      <p class="note" id="sel-${esc(ws.id)}"></p></div>
    <div class="side-acts">
      <button class="btn pri" data-act="work">Your work and checkpoints</button>
      <button class="btn" data-act="save-folders">Save folder choices</button>
      <button class="btn" data-act="latest">Get latest</button>
      <button class="btn" data-act="web">Open project</button>
      <button class="btn" data-act="share" title="A link that opens this project in someone's MultiParity app">Copy link</button>
      <button class="btn" data-act="move">Move folder…</button>
      <button class="btn" data-act="disconnect">Stop syncing</button>
      ${removeHtml(ws)}
      <p>${esc(ws.root)}</p>
      <p>Branch ${esc(ws.branch_name)} · as ${esc(ws.account_email)}</p>
    </div></div>`;
}

// ------------------------------------------------------------------ folder tree (selective sync)

function flatten(node, depth, out) {
  for (const c of node.children) { out.push({ node: c, depth }); if (depth < 2) flatten(c, depth + 1, out); }
  return out;
}

function descendants(node) {
  const out = [];
  (function walk(n) { for (const c of n.children) { out.push(c.path); walk(c); } })(node);
  return out;
}

function stateOf(wsId, node) {
  const set = state.checked[wsId];
  const all = [node.path, ...descendants(node)];
  const on = all.filter((p) => set.has(p)).length;
  return on === 0 ? "none" : on === all.length ? "all" : "some";
}

function treeHtml(wsId, root) {
  const items = flatten(root, 0, []);
  if (!items.length) return `<p class="note">This project has no folders yet.</p>`;
  return `<ul class="tree">${items.map(({ node, depth }) => {
    const s = stateOf(wsId, node);
    return `<li class="${s === "none" ? "dim" : ""}" style="padding-left:${10 + depth * 20}px">
      <input class="tri" type="checkbox" data-path="${esc(node.path)}" aria-label="Keep ${esc(node.path)} on this computer" ${s === "all" ? "checked" : ""} data-ind="${s === "some"}">
      <span class="n">${esc(node.name)}</span><span class="sz">${human(node.size)}</span><span class="sz">${human(node.local_size)} here</span></li>`;
  }).join("")}</ul>`;
}

function initChecked(wsId, root) {
  const set = new Set();
  (function walk(n) {
    if (n.included === "all") { set.add(n.path); for (const d of descendants(n)) set.add(d); return; }
    for (const c of n.children) walk(c);
  })(root);
  state.checked[wsId] = set;
}

function selection(wsId, root) {
  const set = state.checked[wsId];
  const include = [];
  let any = false;
  (function walk(n) {
    for (const c of n.children) {
      const s = stateOf(wsId, c);
      if (s === "all") { include.push(c.path); any = true; }
      else if (s === "some") { any = true; walk(c); }
    }
  })(root);
  const everything = root.children.every((c) => stateOf(wsId, c) === "all");
  return { include: everything ? [] : include, any };
}

function updateSelectionNote(wsId) {
  const root = state.trees[wsId];
  const el = document.getElementById(`sel-${wsId}`);
  if (!root || !el) return;
  const set = state.checked[wsId];
  let bytes = 0;
  (function walk(n) { for (const c of n.children) { if (stateOf(wsId, c) === "all") bytes += c.size; else walk(c); } })(root);
  el.textContent = `After saving: ${human(bytes)} on this computer. Files you have edited stay, whatever you untick.`;
  document.querySelectorAll(`.tri`).forEach((cb) => { cb.indeterminate = cb.dataset.ind === "true"; });
  void set;
}

async function loadTree(ws) {
  try {
    const root = await api(`/workspaces/${ws.id}/folders`);
    state.trees[ws.id] = root;
    initChecked(ws.id, root);
  } catch (e) {
    state.trees[ws.id] = { children: [] };
  }
  renderProjects();
  updateSelectionNote(ws.id);
}

// ------------------------------------------------------------------ actions

function findRow(key) {
  for (const g of state.groups) for (const p of g.projects) if (`${g.account.id}:${p.project.id}` === key) return { g, p, ws: p.workspaces[0] || null };
  return null;
}

async function onAction(act, key, el) {
  const r = findRow(key);
  if (!r) return;
  const { g, p, ws } = r;
  if (act === "pin") {
    pins.has(key) ? pins.delete(key) : pins.add(key);
    savePrefs();
    return renderProjects();
  }
  if (act === "toggle") {
    state.open = state.open === key ? null : key;
    renderProjects();
    if (state.open && ws) { loadTree(ws); loadStatus(ws); }
    return;
  }
  if (act === "switch") return ws ? confirmDisconnect(ws, p) : syncWizard(g, p);
  if (act === "connect") return syncWizard(g, p);
  if (act === "work") return openWork(ws.id);
  if (act === "move") return moveFolderDialog(ws, p);
  if (act === "disconnect") return confirmDisconnect(ws, p);
  if (act === "remove") return confirmRemove(ws, p);
  if (act === "share") {
    const url = `${g.account.server.replace(/\/+$/, "")}/open/p/${p.project.id}`;
    try { await navigator.clipboard.writeText(url); toast(`Copied a link to ${p.project.name}. It opens in the app for anyone with access to it.`); }
    catch (_) { prompt("Copy this link:", url); }
    return;
  }
  if (act === "web") return invoke("open_server_page", { accountId: g.account.id, path: `/p/${p.project.id}/today` }) ?? window.open(`${g.account.server}/p/${p.project.id}/today`);
  if (act === "latest") {
    el.disabled = true; el.textContent = "Getting latest…";
    try { const res = await api(`/workspaces/${ws.id}/get-latest`, { method: "POST", body: "{}" }); el.textContent = `Got ${res.downloaded} file${res.downloaded === 1 ? "" : "s"}`; }
    catch (e) { alert(e.message); el.textContent = "Get latest"; }
    el.disabled = false; setTimeout(load, 800);
    return;
  }
  if (act === "save-folders") {
    const root = state.trees[ws.id];
    const { include, any } = selection(ws.id, root);
    if (!any) { alert("Tick at least one folder, or stop syncing this project."); return; }
    el.disabled = true; el.textContent = "Saving…";
    try {
      const res = await api(`/workspaces/${ws.id}/sync`, { method: "PUT", body: JSON.stringify({ include, exclude: [] }) });
      const rep = res.report || {};
      el.textContent = "Saved";
      if (rep.kept && rep.kept.length) alert(`${rep.kept.length} file(s) with unpublished edits were kept in folders you unticked.`);
    } catch (e) { alert(e.message); el.textContent = "Save folder choices"; }
    el.disabled = false;
    delete state.trees[ws.id];
    await load();
    const again = findRow(key);
    if (again && again.ws) loadTree(again.ws);
  }
}

async function loadStatus(ws) {
  try { state.statuses[ws.id] = await api(`/workspaces/${ws.id}/status`); renderProjects(); renderHere(); updateSelectionNote(ws.id); } catch (_) {}
}

function dialog(html, onSubmit) {
  const dlg = $("#dlg"); const body = $("#dlg-body");
  body.innerHTML = html;
  // The sync wizard (wizard.js) listens for changes and typing too; other dialogs do not.
  body.onchange = null; body.oninput = null;
  body.onsubmit = async (e) => {
    const btn = e.submitter;
    if (!btn || btn.value === "cancel") return;
    e.preventDefault();
    await onSubmit(btn.value, body, dlg);
  };
  dlg.showModal();
}

/** Every project of a production this account can see (not only the ones the filter shows). */
function allInProduction(accountId, prodId) {
  const g = state.groups.find((x) => x.account.id === accountId);
  return g ? g.projects.filter((p) => p.project.production?.id === prodId) : [];
}

/** A project name as a folder name: no characters Windows or macOS refuse. */
const folderName = (n) => n.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/[. ]+$/, "").trim() || "Project";

/** Sync a whole production: one folder for it, each project in its own subfolder
 *  (Emberfall\Art, Emberfall\Audio…), choosing which. Each one is an ordinary synced folder. */
async function productionDialog(accountId, prodId) {
  const g = state.groups.find((x) => x.account.id === accountId);
  const items = allInProduction(accountId, prodId).sort((a, b) => Number(!!b.project.is_main) - Number(!!a.project.is_main) || a.project.name.localeCompare(b.project.name));
  if (!g || !items.length) return;
  const pr = items[0].project.production;
  const org = items[0].project.org.name;
  const synced = items.find((x) => x.workspaces[0]);
  const root = (await invoke("default_root")) || "";
  const sep = (synced?.workspaces[0].root || root).includes("\\") ? "\\" : "/";
  // Next to an already synced project of it, else under the usual place: <root>\<organization>\<production>.
  const base = synced ? synced.workspaces[0].root.split(sep).slice(0, -1).join(sep) : root ? [root, org, folderName(pr.name)].join(sep) : "";
  const row = (x) => {
    const ws = x.workspaces[0];
    const main = x.project.is_main ? ` <span class="chip main">Main</span>` : "";
    return ws
      ? `<li><label class="pick on"><input type="checkbox" checked disabled><span><strong>${esc(x.project.name)}${main}</strong><small>Already at ${esc(ws.root)}</small></span></label></li>`
      : `<li data-id="${esc(x.project.id)}"><label class="pick"><input type="checkbox" name="pp" value="${esc(x.project.id)}" checked><span><strong>${esc(x.project.name)}${main}</strong><small>${human(x.project.size)}, ${x.project.file_count} files</small></span><em class="st"></em></label></li>`;
  };
  dialog(`<h2>Sync ${esc(pr.name)} to this computer</h2>
    <p class="note">Each project goes in its own folder inside this one. Folders that already have files from a project are kept and matched; nothing is deleted or replaced.</p>
    <div class="pathrow"><input id="pfolder" value="${esc(base)}" aria-label="Folder for ${esc(pr.name)}"><button class="btn" value="pick">Choose…</button></div>
    <ul class="prod-pick">${items.map(row).join("")}</ul>
    <p class="err" id="perr" role="alert"></p>
    <div class="dlg-acts"><button class="btn" value="cancel">Cancel</button><button class="btn pri" value="go">Sync selected</button></div>`,
    async (what, body, dlg) => {
      const input = $("#pfolder", body);
      if (what === "pick") { const f = await invoke("pick_folder", { start: input.value || null }); if (f) input.value = f; return; }
      if (what === "done") { dlg.close(); return; }
      const folder = input.value.trim();
      const ids = [...body.querySelectorAll('input[name="pp"]:checked')].map((i) => i.value);
      if (!folder) { $("#perr", body).textContent = "Choose a folder first."; return; }
      if (!ids.length) { $("#perr", body).textContent = "Tick at least one project."; return; }
      $("#perr", body).textContent = "";
      const go = body.querySelector('button[value="go"]');
      go.disabled = true; go.textContent = "Syncing…";
      body.querySelectorAll('input[name="pp"], #pfolder, button[value="pick"]').forEach((x) => { x.disabled = true; });
      let ok = 0;
      for (const id of ids) {
        const x = items.find((y) => y.project.id === id);
        const st = body.querySelector(`li[data-id="${CSS.escape(id)}"] .st`);
        st.textContent = "Syncing…"; st.className = "st busy";
        try {
          await api("/connect", { method: "POST", body: JSON.stringify({ account_id: accountId, project_id: id, folder: `${folder}${sep}${folderName(x.project.name)}`, dry_run: false }) });
          st.textContent = "Done"; st.className = "st good"; ok++;
        } catch (e) {
          st.textContent = e.message; st.className = "st bad";
        }
      }
      go.textContent = "Done"; go.value = "done"; go.disabled = false;
      toast(ok === ids.length ? `${pr.name}: ${ok} project${ok === 1 ? "" : "s"} now syncing in ${folder}.` : `${pr.name}: ${ok} of ${ids.length} synced. The others say why in the list.`, ok !== ids.length);
      await load();
    });
}

/** Move a synced folder elsewhere on this computer. Same drive: a rename. Another drive: a copy
 *  with times kept, then the old folder is removed. Nothing is downloaded again. */
async function moveFolderDialog(ws, p) {
  const sep = ws.root.includes("\\") ? "\\" : "/";
  const parent = ws.root.split(sep).slice(0, -1).join(sep);
  const size = human(ws.local_bytes);
  dialog(`<h2>Move ${esc(p.project.name)}</h2>
    <p class="note">Now at <b>${esc(ws.root)}</b> (${size}). Choose a new or empty folder. On the same drive this is instant; to another drive everything is copied, checked, and then the old folder is removed. Nothing is downloaded again.</p>
    <div class="pathrow"><input id="mfolder" value="${esc(ws.root)}" aria-label="New folder"><button class="btn" value="pick">Choose…</button></div>
    <p class="note">Close apps that have files from this folder open first.</p>
    <p class="err" id="merr" role="alert"></p>
    <div class="dlg-acts"><button class="btn" value="cancel">Cancel</button><button class="btn pri" value="move">Move folder</button></div>`,
    async (what, body, dlg) => {
      const input = $("#mfolder", body);
      if (what === "pick") {
        const f = await invoke("pick_folder", { start: parent || null });
        if (f) input.value = `${f}${sep}${p.project.name}`;
        return;
      }
      const to = input.value.trim();
      if (!to || to === ws.root) { $("#merr", body).textContent = "Choose a different folder."; return; }
      const btn = body.querySelector('button[value="move"]');
      btn.disabled = true; btn.textContent = "Moving…";
      try {
        const r = await api(`/workspaces/${ws.id}/move`, { method: "POST", body: JSON.stringify({ to }) });
        dlg.close();
        if (window.toast) toast(r.method === "renamed" ? `Moved to ${r.to}.` : `Copied ${human(r.bytes)} to ${r.to}.${r.old_folder_left ? " The old folder could not be fully removed." : ""}`, !!r.old_folder_left);
        if (r.old_folder_left) alert(r.old_folder_left);
        delete state.trees[ws.id];
        await load();
        if (window.work && work.wsId === ws.id && $("#v-work").classList.contains("on")) openWork(ws.id);
      } catch (e) {
        $("#merr", body).textContent = e.message;
        btn.disabled = false; btn.textContent = "Move folder";
      }
    });
}

function confirmDisconnect(ws, p) {
  dialog(`<h2>Stop syncing ${esc(p.project.name)}?</h2>
    <p>The folder <b>${esc(ws.root)}</b> and every file in it stay where they are. MultiParity stops watching it, and you can turn it back on at any time.</p>
    <div class="dlg-acts"><button class="btn" value="cancel">Keep syncing</button><button class="btn pri" value="go">Stop syncing</button></div>`,
    async (_, __, dlg) => { await api(`/workspaces/${ws.id}/disconnect`, { method: "POST", body: "{}" }); dlg.close(); load(); });
}

/** Unpublished changes in a synced folder, once its status is known (null until then). */
function unpublishedIn(ws) {
  const st = state.statuses[ws.id];
  return st ? st.new.length + st.edited.length + st.deleted.length : null;
}

/** Remove from this computer, marked Safe when everything in the folder is published. */
function removeHtml(ws) {
  const n = unpublishedIn(ws);
  const mark = n === null ? `<span class="safe wait">Checking…</span>`
    : n ? `<span class="safe no" title="${n} file${n === 1 ? " has" : "s have"} changes that are not published">Unsafe</span>`
    : `<span class="safe yes" title="Everything here is published">Safe</span>`;
  return `<div class="remove-row"><button class="btn danger" data-act="remove">Remove from this computer…</button>${mark}</div>`;
}

async function confirmRemove(ws, p) {
  // Look again now: the folder may have changed since the list was drawn.
  try { state.statuses[ws.id] = await api(`/workspaces/${ws.id}/status`); } catch (_) {}
  const st = state.statuses[ws.id];
  const n = unpublishedIn(ws) || 0;
  const ignored = st && st.ignored ? st.ignored : 0;
  const name = p.project.name;
  dialog(`<h2>Remove ${esc(name)} from this computer?</h2>
    <p>This deletes the folder <b>${esc(ws.root)}</b> and everything in it from this computer, and stops syncing it.</p>
    ${n ? `<div class="notice bad"><b>Unsafe: ${n} file${n === 1 ? " has" : "s have"} changes that are not published.</b> They are not on the server, so they are gone for good, along with the checkpoints kept on this computer. Publish them first if you want to keep them.</div>`
        : `<div class="notice good"><b>Safe:</b> everything in this folder is published. The server keeps every file, and you can sync ${esc(name)} again at any time.</div>`}
    ${ignored ? `<p class="note">${ignored} ignored file${ignored === 1 ? " or folder" : "s or folders"} (renders, caches and the like) are only on this computer and are deleted too.</p>` : ""}
    <p class="note">Files on the server and on other people's computers are not touched.</p>
    <label class="wz-field"><span>Type <b>${esc(name)}</b> to confirm</span><input id="rm-name" autocomplete="off" spellcheck="false"></label>
    <p class="err" id="rm-err" role="alert" hidden></p>
    <div class="dlg-acts"><button class="btn" value="cancel">Keep it</button><button class="btn danger" value="go">${n ? `Delete, losing ${n} change${n === 1 ? "" : "s"}` : "Remove from this computer"}</button></div>`,
    async (_, body, dlg) => {
      const typed = $("#rm-name", body).value;
      const err = $("#rm-err", body);
      if (typed.trim() !== name.trim()) { err.textContent = `Type ${name} exactly to confirm.`; err.hidden = false; $("#rm-name", body).focus(); return; }
      const btn = body.querySelector("button[value=go]");
      btn.disabled = true; btn.textContent = "Deleting…";
      try {
        const r = await api(`/workspaces/${ws.id}/remove`, { method: "POST", body: JSON.stringify({ confirm: typed, unpublished: n > 0 }) });
        dlg.close();
        toast(r.left ? `Removed ${name} from this computer. ${r.left} file${r.left === 1 ? " was" : "s were"} open in another app and stayed in ${r.root}.` : `Removed ${name} from this computer.`);
        delete state.statuses[ws.id];
        load();
      } catch (e) {
        err.textContent = e.message; err.hidden = false;
        btn.disabled = false; btn.textContent = "Try again";
      }
    });
  setTimeout(() => { const i = $("#rm-name"); if (i) i.focus(); }, 0);
}

// ------------------------------------------------------------------ accounts

function renderAccounts() {
  loadNotifyPrefs();
  const ul = $("#accts");
  if (!state.accounts.length) { ul.innerHTML = `<li><div><strong>No accounts yet</strong><small>Add one with the form.</small></div></li>`; return; }
  ul.innerHTML = state.accounts.map((a) => {
    const ad = state.admin[a.id];
    const what = ad && ad.admin ? (ad.server_admin ? "Server admin" : `Admin of ${ad.orgs.map((o) => o.name).join(", ")}`) : "";
    return `<li><div><strong>${esc(a.label ? `${a.name}, ${a.label}` : a.name)}</strong><small>${esc(a.email)} · ${esc(a.server)}${what ? ` · ${esc(what)}` : ""}</small></div>
    <span class="acts">${ad && ad.admin ? `<button class="btn sm" data-admin="${esc(a.id)}">Admin</button>` : ""}<button class="btn sm" data-signout="${esc(a.id)}">Sign out</button></span></li>`;
  }).join("");
}

// ------------------------------------------------------------------ updates (app only)

async function renderUpdate(force) {
  if (!tauri) return;
  const el = $("#upd");
  let st;
  try { st = await tauri.invoke(force ? "check_update" : "update_status"); }
  catch (e) { el.hidden = false; el.innerHTML = `<span>Version ${esc((await tauri.invoke("update_status")).current)}</span><small>${esc(String(e))}</small>`; return; }
  el.hidden = false;
  el.innerHTML = st.ready
    ? `<button class="btn sm pri" id="upd-go">Restart to update to ${esc(st.ready)}</button>`
    : `<span>Version ${esc(st.current)}</span><button class="link" id="upd-check" ${st.checking ? "disabled" : ""}>${st.checking ? "Checking…" : force ? "Up to date" : "Check for updates"}</button>`;
}

$("#upd").addEventListener("click", async (e) => {
  const t = e.target.closest("button") || e.target;
  if (t.id === "upd-check") { t.textContent = "Checking…"; t.disabled = true; renderUpdate(true); }
  if (t.id === "upd-go") {
    t.disabled = true; t.textContent = "Updating…";
    try { await tauri.invoke("install_update"); } catch (err) { alert(String(err)); renderUpdate(); }
  }
});
renderUpdate();
setInterval(() => renderUpdate(), 10 * 60 * 1000);

async function loadNotifyPrefs() {
  try {
    const p = await api("/notifications/settings");
    for (const box of document.querySelectorAll("#notify-prefs input")) box.checked = !!p[box.dataset.pref];
  } catch (_) {}
}

$("#notify-prefs").addEventListener("change", async () => {
  const body = {};
  for (const box of document.querySelectorAll("#notify-prefs input")) body[box.dataset.pref] = box.checked;
  try { await api("/notifications/settings", { method: "PUT", body: JSON.stringify(body) }); }
  catch (e) { alert(e.message); loadNotifyPrefs(); }
});

$("#login").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const err = $("#login-err"); err.textContent = "";
  try {
    await api("/accounts/login", { method: "POST", body: JSON.stringify(Object.fromEntries(f)) });
    e.target.reset();
    await load();
    showView("projects");
  } catch (ex) { err.textContent = ex.message; }
});

$("#accts").addEventListener("click", async (e) => {
  const adm = e.target.closest("[data-admin]");
  if (adm) return openAdmin(adm.dataset.admin);
  const id = (e.target.closest("[data-signout]") || {}).dataset?.signout;
  if (!id) return;
  const a = state.accounts.find((x) => x.id === id);
  dialog(`<h2>Sign out of ${esc(a.email)}?</h2><p>Folders that use this account keep their files. They stop syncing until you sign in again.</p>
    <div class="dlg-acts"><button class="btn" value="cancel">Stay signed in</button><button class="btn pri" value="go">Sign out</button></div>`,
    async (_, __, dlg) => { await api(`/accounts/${id}`, { method: "DELETE" }); dlg.close(); load(); });
});

// ------------------------------------------------------------------ wiring

function showView(v) {
  document.querySelectorAll(".nav button").forEach((b) => b.dataset.view === v ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  document.querySelectorAll(".view").forEach((s) => s.classList.toggle("on", s.id === `v-${v}`));
  if (v !== "work" && window.work) work.close();
  // A project's own look shows only inside it.
  if (v !== "work") MPTheme.applyChosen(null);
  if (v === "accounts") renderAccounts();
  if (v === "plugins" && window.renderPlugins) renderPlugins();
  if (v !== "plugin" && window.plugins) { plugins.appView = null; renderPluginNav(); }
  if (window.syncPluginTab) syncPluginTab();
  renderHere();
}

$(".nav").addEventListener("click", (e) => {
  const v = (e.target.closest("button") || {}).dataset?.view;
  if (v === "admin") {
    // One account to administer: straight there. Several: pick on the Accounts page.
    const mine = state.accounts.filter((a) => state.admin[a.id] && state.admin[a.id].admin);
    return mine.length === 1 ? openAdmin(mine[0].id) : showView("accounts");
  }
  if (v) showView(v);
});
$("#here").addEventListener("click", (e) => { const b = e.target.closest("[data-ws]"); if (b) openWork(b.dataset.ws); });
$("#filters").addEventListener("click", (e) => {
  const f = (e.target.closest("button") || {}).dataset?.f; if (!f) return;
  state.filter = f;
  document.querySelectorAll("#filters button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.f === f));
  renderProjects();
});
$("#q").addEventListener("input", (e) => { state.q = e.target.value; renderProjects(); });
$("#pview").innerHTML = [["cards", "layout-list", "Cards"], ["tree", "list-tree", "Tree"], ["map", "layout-dashboard", "Space map"]]
  .map(([v, ic, label]) => `<button type="button" role="radio" data-v="${v}" title="${label}" aria-checked="false">${icon(ic)}<span class="sr">${label}</span></button>`).join("");
$("#pview").addEventListener("click", (e) => {
  const b = e.target.closest("[data-v]");
  if (!b) return;
  prefs.view = b.dataset.v;
  savePrefs();
  renderProjects();
  const open = state.open && findRow(state.open);
  if (open && open.ws) loadTree(open.ws);
});
$("#psort").addEventListener("change", (e) => { prefs.sort = e.target.value; savePrefs(); renderProjects(); });
$("#pfold").addEventListener("click", (e) => {
  const keys = foldKeys(rows());
  if (e.currentTarget.dataset.to === "fold") keys.forEach((k) => folded.add(k)); else keys.forEach((k) => folded.delete(k));
  savePrefs();
  renderProjects();
});
$("#refresh").addEventListener("click", async (e) => {
  const b = e.currentTarget;
  if (b.disabled) return;
  b.disabled = true;
  b.lastChild.textContent = "Refreshing…";
  state.statuses = {};
  state.trees = {};
  try {
    await load();
    // The open project's folders and edits, and every synced folder's counts.
    const open = state.open && findRow(state.open);
    if (open && open.ws) loadTree(open.ws);
    for (const g of state.groups) for (const p of g.projects) for (const w of p.workspaces) loadStatus(w);
  } finally {
    b.disabled = false;
    b.lastChild.textContent = "Refresh";
  }
});
$("#list").addEventListener("click", (e) => {
  const tri = e.target.closest(".tri");
  if (tri) {
    const art = tri.closest(".proj"); const r = findRow(art.dataset.key);
    const wsId = r.ws.id; const set = state.checked[wsId];
    const node = (function find(n) { if (n.path === tri.dataset.path) return n; for (const c of n.children) { const x = find(c); if (x) return x; } return null; })(state.trees[wsId]);
    const on = stateOf(wsId, node) !== "all";
    for (const p of [node.path, ...descendants(node)]) on ? set.add(p) : set.delete(p);
    renderProjects(); updateSelectionNote(wsId);
    return;
  }
  const pa = e.target.closest("[data-pact]");
  if (pa) { e.stopPropagation(); return productionDialog(pa.dataset.account, pa.dataset.prod); }
  const fold = e.target.closest("[data-fold]");
  if (fold) {
    const k = fold.dataset.fold;
    folded.has(k) ? folded.delete(k) : folded.add(k);
    savePrefs();
    return renderProjects();
  }
  const tile = e.target.closest("[data-mapkey]");
  if (tile) return onAction("toggle", tile.dataset.mapkey, tile);
  const el = e.target.closest("[data-act]");
  if (!el) return;
  e.stopPropagation();
  const key = el.closest(".proj").dataset.key;
  onAction(el.dataset.act, key, el);
});
$("#list").addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-mapkey]")) {
    e.preventDefault();
    return onAction("toggle", e.target.dataset.mapkey, e.target);
  }
  if ((e.key === "Enter" || e.key === " ") && e.target.matches('[data-act="toggle"], [role=switch]')) {
    e.preventDefault();
    const act = e.target.matches("[role=switch]") ? "switch" : "toggle";
    onAction(act, e.target.closest(".proj").dataset.key, e.target);
  }
});

// ------------------------------------------------------------------ progress
// Long work (get latest, publish, syncing a folder, saving a draft) shows in a dock in the corner,
// whichever screen is open: what is happening, how much is done, how fast, and how long is left.

// `closed`: finished cards put away with Done, by folder and start time, so the next run shows again.
const progress = { all: {}, timer: 0, closed: new Set() };
const runId = (key, p) => `${key}@${p.started_ms || 0}`;
const VERB = { "get-latest": "Getting latest", publish: "Publishing", connect: "Syncing", draft: "Saving a draft", export: "Exporting", plugin: "Running" };

function nameFor(key) {
  const pid = key.startsWith("connect:") ? key.slice(8) : null;
  // A plugin's run: "<folder id>:plugin:<plugin id>".
  if (key.includes(":plugin:")) key = key.split(":plugin:")[0];
  for (const g of state.groups) for (const p of g.projects) {
    if (pid ? p.project.id === pid : p.workspaces.some((w) => w.id === key)) return p.project.name;
  }
  return "";
}

const clock = (secs) => secs < 60 ? `${Math.max(1, Math.round(secs))} s` : secs < 3600 ? `${Math.round(secs / 60)} min` : `${(secs / 3600).toFixed(1)} h`;

function progressCard(key, p) {
  const name = nameFor(key);
  const byBytes = p.bytes_total > 0;
  // All the data is here or sent; the last checks and saving are left.
  const wrapping = byBytes && p.bytes_done >= p.bytes_total && !p.finished;
  const frac = p.finished ? 1 : byBytes ? Math.min(1, p.bytes_done / p.bytes_total) : p.files_total ? Math.min(1, p.files_done / p.files_total) : null;
  const left = byBytes && p.rate > 0 && !p.finished && p.bytes_done < p.bytes_total ? (p.bytes_total - p.bytes_done) / p.rate : null;
  const amount = p.finished ? ""
    : byBytes ? `${human(p.bytes_done)} of ${human(p.bytes_total)}${p.files_total ? ` · ${p.files_done.toLocaleString()} of ${p.files_total.toLocaleString()} files` : ""}`
    : p.files_total ? `${p.files_done.toLocaleString()} of ${p.files_total.toLocaleString()} files` : "";
  const speed = !p.finished && !wrapping && p.rate > 0 ? `${human(p.rate)}/s` : "";
  return `<li class="${p.finished ? "done" : ""}">
    <div class="ptop"><b>${icon({ "get-latest": "cloud-download", publish: "cloud-upload", connect: "folder-sync", draft: "save", export: "archive", plugin: "puzzle" }[p.op] || "loader-circle")}${esc(VERB[p.op] || "Working on")}${name ? ` ${esc(name)}` : ""}</b><span>${frac === null ? "" : `${Math.floor(frac * 100)}%`}</span></div>
    <i class="pbar ${frac === null ? "wait" : ""}"><b style="width:${frac === null ? 100 : (frac * 100).toFixed(1)}%"></b></i>
    <div class="pmeta"><span>${esc(p.finished ? "Finished" : wrapping ? "Finishing" : p.phase)}</span>${p.finished
      ? `<button class="pdone" type="button" data-pdone="${esc(runId(key, p))}">Done</button>`
      : `<span>${[amount, speed, left !== null && left > 2 ? `about ${clock(left)} left` : ""].filter(Boolean).map(esc).join(" · ")}</span>`}</div>
    ${p.current && !p.finished ? `<small title="${esc(p.current)}">${esc(p.current.split("/").pop())}</small>` : ""}
  </li>`;
}

function renderProgress() {
  const dock = $("#pdock");
  if (!dock) return;
  const items = Object.entries(progress.all).filter(([k, p]) => !(p.finished && progress.closed.has(runId(k, p))));
  dock.hidden = !items.length;
  dock.innerHTML = items.length ? `<ul>${items.map(([k, p]) => progressCard(k, p)).join("")}</ul>` : "";
  // The sidebar marks folders with work under way.
  document.querySelectorAll("#here button[data-ws]").forEach((b) => b.classList.toggle("busy", !!(progress.all[b.dataset.ws] && !progress.all[b.dataset.ws].finished)));
}

async function pollProgress() {
  clearTimeout(progress.timer);
  let busy = false;
  if (!document.hidden) {
    try {
      progress.all = (await api("/progress")) || {};
      busy = Object.values(progress.all).some((p) => !p.finished);
    } catch (_) { progress.all = {}; }
    renderProgress();
  }
  progress.timer = setTimeout(pollProgress, busy ? 350 : 2500);
}
$("#pdock")?.addEventListener("click", (e) => {
  const b = e.target.closest("[data-pdone]");
  if (!b) return;
  progress.closed.add(b.dataset.pdone);
  renderProgress();
});
/** Look at once (an operation was just started from this window). */
function watchProgress() { setTimeout(pollProgress, 150); }
pollProgress();

load();
setInterval(() => { if (!document.hidden && !$("#dlg").open && !$("#v-work").classList.contains("on")) load(); }, 30000);
// Unpublished counts in the sidebar, for every synced folder.
async function loadAllStatuses() {
  for (const g of state.groups) for (const p of g.projects) for (const w of p.workspaces) {
    try { state.statuses[w.id] = await api(`/workspaces/${w.id}/status`); } catch (_) {}
  }
  renderHere();
}
setInterval(() => { if (!document.hidden) loadAllStatuses(); }, 60000);
setTimeout(loadAllStatuses, 1500);
