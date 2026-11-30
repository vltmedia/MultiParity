// MultiParity desktop: the wizard for syncing a project to this computer for the first time.
// Where it goes (a folder that already has the files, a new folder, or the folder shown), then,
// for a folder with files of its own, publishing them now or later. Uses helpers from app.js.
"use strict";

const wiz = { g: null, p: null, step: "where", kind: "here", here: "", existing: "", parent: "", name: "", report: null, ws: null, files: [], on: new Set(), message: "", error: "", busy: false, folders: null, exclude: [], fsel: null };

async function syncWizard(g, p) {
  const root = (await invoke("default_root")) || "";
  const sep = root.includes("\\") ? "\\" : "/";
  const parent = root ? [root, folderName(p.project.org.name)].join(sep) : "";
  Object.assign(wiz, {
    g, p, sep, step: "where", kind: "here", report: null, ws: null, files: [], on: new Set(), message: "", error: "", busy: false, folders: null, exclude: [], fsel: null,
    here: parent ? `${parent}${sep}${folderName(p.project.name)}` : "", existing: "", parent, name: folderName(p.project.name),
  });
  const dlg = $("#dlg"); const body = $("#dlg-body");
  body.onsubmit = async (e) => {
    const btn = e.submitter;
    if (!btn || btn.value === "cancel") return;
    e.preventDefault();
    await wizAct(btn.value);
  };
  body.onchange = wizChange;
  body.oninput = (e) => { if (e.target.id === "wz-msg") wiz.message = e.target.value; else if (e.target.id === "wz-name" || e.target.id === "wz-parent") { wiz[e.target.id === "wz-name" ? "name" : "parent"] = e.target.value; const s = $("#wz-full", body); if (s) s.textContent = newFolder(); } else if (e.target.id === "wz-path") wiz[wiz.kind] = e.target.value; };
  wizRender();
  if (!dlg.open) dlg.showModal();
}

const newFolder = () => wiz.parent && wiz.name.trim() ? `${wiz.parent.replace(/[\\/]+$/, "")}${/\\/.test(wiz.parent) ? "\\" : "/"}${folderName(wiz.name.trim())}` : "";
const wizFolder = () => wiz.kind === "new" ? newFolder() : wiz[wiz.kind].trim();
const steps = (n, of) => `<p class="wz-step">Step ${n} of ${of}</p>`;

function wizRender() {
  const body = $("#dlg-body");
  const name = esc(wiz.p.project.name);
  const err = wiz.error ? `<p class="err" role="alert">${esc(wiz.error)}</p>` : "";
  const dis = wiz.busy ? "disabled" : "";
  let html = "";
  if (wiz.step === "where") {
    const opt = (k, title, text) => `<label class="wz-opt ${wiz.kind === k ? "on" : ""}"><input type="radio" name="wz-kind" value="${k}" ${wiz.kind === k ? "checked" : ""}><span><strong>${title}</strong><small>${text}</small></span></label>`;
    html = `${steps(1, 2)}<h2>Sync ${name} to this computer</h2>
      <p class="note">Where should ${name} go?</p>
      <div class="wz-opts" role="radiogroup" aria-label="Where it goes">
        ${opt("existing", "A folder that already has my files", "You have been working on this project outside MultiParity. Your files are kept and matched with the server; nothing is deleted or replaced.")}
        ${opt("new", "A new folder", "Download everything from the server into a new folder you name.")}
        ${opt("here", "The folder shown here", wiz.here ? `<span class="wz-path">${esc(wiz.here)}</span>` : "Choose it on the next step.")}
      </div>
      ${err}
      <div class="dlg-acts"><button class="btn" value="cancel">Cancel</button><button class="btn pri" value="next">Next</button></div>`;
  } else if (wiz.step === "folder") {
    const k = wiz.kind;
    const r = wiz.report;
    const check = k === "existing" && r ? `<ul class="adopt">
        <li style="--k:var(--new)"><b>${r.matched}</b><div><strong>Already match the server</strong><small>Nothing to download for these.</small></div></li>
        <li style="--k:var(--acc)"><b>${r.different.length}</b><div><strong>Different from the server</strong><small>Kept as they are and shown as edited.</small></div></li>
        <li style="--k:var(--hold)"><b>${r.local_only}</b><div><strong>Only in this folder</strong><small>Kept and shown as new.</small></div></li>
        <li><b>${r.to_download}</b><div><strong>To download</strong><small>${human(r.download_bytes)}</small></div></li></ul>` : "";
    const pathRow = (id, v, label) => `<div class="pathrow"><input id="${id}" value="${esc(v)}" aria-label="${label}" ${dis}><button class="btn" value="pick:${id}" ${dis}>Choose…</button></div>`;
    html = `${steps(2, 2)}<h2>${k === "existing" ? "Choose the folder with your files" : k === "new" ? "Name the new folder" : `Sync ${name} here`}</h2>
      ${k === "existing" ? `<p class="note">The folder that holds ${name}'s files, the one with the project's top-level folders in it.</p>${pathRow("wz-path", wiz.existing, "Folder with your files")}${check}`
      : k === "new" ? `<label class="wz-field"><span>Inside</span>${pathRow("wz-parent", wiz.parent, "Make the new folder inside")}</label>
          <label class="wz-field"><span>Folder name</span><input id="wz-name" value="${esc(wiz.name)}" ${dis}></label>
          <p class="note">The new folder: <span class="wz-path" id="wz-full">${esc(newFolder())}</span></p>`
      : `<p class="note">The project downloads into this folder. It is made if it is not there yet.</p>${pathRow("wz-path", wiz.here, "Folder")}`}
      <div class="wz-scope"><div><strong>Folders to download</strong><small id="wz-scope-text">${esc(scopeText())}</small></div><button class="btn" value="folders" ${dis}>Choose folders…</button></div>
      ${err}
      <div class="dlg-acts"><button class="btn" value="back" ${dis}>Back</button>${k === "existing" ? `<button class="btn" value="check" ${dis}>Check the folder</button>` : ""}<button class="btn pri" value="connect" ${dis}>${wiz.busy ? "Syncing…" : k === "existing" ? "Sync this folder" : k === "new" ? "Make the folder and download" : "Download here"}</button></div>`;
  } else if (wiz.step === "ask") {
    const n = wiz.files.length;
    html = `<p class="wz-step">Synced</p><h2>Publish your files now?</h2>
      <p class="note">${name} is synced to <span class="wz-path">${esc(wiz.ws.root)}</span>. ${plural(n, "file")} in it ${n === 1 ? "is" : "are"} not on the server yet, or differ${n === 1 ? "s" : ""} from it. Nobody else sees ${n === 1 ? "it" : "them"} until you publish.</p>
      <div class="dlg-acts"><button class="btn" value="later">Later, I'll publish myself</button><button class="btn pri" value="pick">Publish now</button></div>`;
  } else if (wiz.step === "pick") {
    const n = wiz.on.size;
    html = `<p class="wz-step">Publishing, 1 of 2</p><h2>Tick what to publish</h2>
      <p class="note">Next, choose the files and folders to send to everyone. Untick anything that should stay on this computer only, like renders or caches.</p>
      <div class="wsel wz-sel"><span>${n} of ${wiz.files.length} ticked</span><button type="button" class="link" data-wz="all">Select all</button><button type="button" class="link" data-wz="none">Clear all</button></div>
      <div class="wz-tree" role="tree">${wzTreeHtml(wiz.tree, 0)}</div>
      <div class="dlg-acts"><button class="btn" value="skip">Skip, publish later</button><button class="btn pri" value="to-msg" ${n ? "" : "disabled"}>Next</button></div>`;
  } else if (wiz.step === "message") {
    const on = wiz.files.filter((f) => wiz.on.has(f.path));
    const bytes = on.reduce((a, f) => a + (f.size || 0), 0);
    html = `<p class="wz-step">Publishing, 2 of 2</p><h2>Say what this change is</h2>
      <p class="note">${plural(on.length, "file")}, ${human(bytes)}, going to ${esc(wiz.ws.branch_name)}. A few words the team will see in the history.</p>
      <label class="sr" for="wz-msg">Say what you changed</label>
      <textarea id="wz-msg" class="wz-msg" placeholder="First version of the project files" ${dis}>${esc(wiz.message)}</textarea>
      ${err}
      <div class="dlg-acts"><button class="btn" value="back-pick" ${dis}>Back</button><button class="btn" value="skip" ${dis}>Skip, publish later</button><button class="btn pri" value="publish" ${dis}>${wiz.busy ? "Publishing…" : `Publish ${plural(on.length, "file")}`}</button></div>`;
  } else if (wiz.step === "done" && wiz.p.project.is_view) {
    html = `<p class="wz-step">All set</p><h2>${name} is synced</h2>
      <div class="wz-how"><strong>${name} is read only</strong>
        <ol><li>It shows files picked from other projects, and updates when people publish there.</li><li>Press Get latest in ${name} to bring the newest files to this computer.</li><li>Edits you make in this folder are not published. Discard puts the view's version back.</li></ol></div>
      <div class="dlg-acts"><button class="btn" value="cancel">Close</button><button class="btn pri" value="open">Open ${name}</button></div>`;
  } else if (wiz.step === "done") {
    html = `<p class="wz-step">${wiz.published ? "Published" : "All set"}</p><h2>${wiz.published ? `Published change ${wiz.published}` : `${name} is synced`}</h2>
      ${wiz.published ? `<p class="note">Everyone on ${name} can now get your files.</p>` : wiz.files.length ? `<p class="note">Your files stay as they are, marked as new or edited, until you publish them.</p>` : ""}
      <div class="wz-how"><strong>Publishing from now on</strong>
        <ol><li>Open ${name} from Projects.</li><li>In Your work, tick the files you changed.</li><li>Say what you changed, and press Publish.</li></ol></div>
      <div class="dlg-acts"><button class="btn" value="cancel">Close</button><button class="btn pri" value="open">Open ${name}</button></div>`;
  }
  body.innerHTML = html;
  if (wiz.step === "pick") syncTicks();
  const f = $("#wz-msg", body);
  if (f && !wiz.busy) f.focus();
}

// ------------------------------------------------------------------ the file tree

function buildTree(files) {
  const root = { name: "", path: "", dirs: new Map(), files: [], all: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    let n = root;
    n.all.push(f.path);
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join("/");
      if (!n.dirs.has(parts[i])) n.dirs.set(parts[i], { name: parts[i], path, dirs: new Map(), files: [], all: [] });
      n = n.dirs.get(parts[i]);
      n.all.push(f.path);
    }
    n.files.push(f);
  }
  wiz.byDir = new Map();
  (function index(n) { wiz.byDir.set(n.path, n.all); for (const d of n.dirs.values()) index(d); })(root);
  return root;
}

function wzTreeHtml(n, depth) {
  const dirs = [...n.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
  const files = [...n.files].sort((a, b) => a.path.localeCompare(b.path));
  return `<ul>${dirs.map((d) => `<li role="treeitem"><details ${depth === 0 && dirs.length + files.length < 12 ? "open" : ""}><summary><input type="checkbox" data-dir="${esc(d.path)}" aria-label="Publish the ${esc(d.name)} folder">${icon("folder")}<strong>${esc(d.name)}</strong><small>${plural(d.all.length, "file")}</small></summary>${wzTreeHtml(d, depth + 1)}</details></li>`).join("")}
    ${files.map((f) => `<li role="treeitem" class="wz-file"><label><input type="checkbox" data-file="${esc(f.path)}">${icon(kindIcon(f.path))}<span>${esc(baseName(f.path))}</span><small>${f.kind === "edited" ? "Edited · " : ""}${human(f.size)}</small></label></li>`).join("")}</ul>`;
}

/** Ticks and half-ticks from the set of ticked files. */
function syncTicks() {
  const body = $("#dlg-body");
  body.querySelectorAll("input[data-file]").forEach((cb) => { cb.checked = wiz.on.has(cb.dataset.file); });
  body.querySelectorAll("input[data-dir]").forEach((cb) => {
    const all = wiz.byDir.get(cb.dataset.dir) || [];
    const n = all.filter((p) => wiz.on.has(p)).length;
    cb.checked = n > 0 && n === all.length;
    cb.indeterminate = n > 0 && n < all.length;
  });
  const sel = $(".wz-sel span", body);
  if (sel) sel.textContent = `${wiz.on.size} of ${wiz.files.length} ticked`;
  const next = body.querySelector('button[value="to-msg"]');
  if (next) next.disabled = !wiz.on.size;
}

function wizChange(e) {
  const t = e.target;
  if (t.name === "wz-kind") { wiz.kind = t.value; wiz.error = ""; wizRender(); return; }
  if (t.dataset.file) { t.checked ? wiz.on.add(t.dataset.file) : wiz.on.delete(t.dataset.file); syncTicks(); }
  if (t.dataset.dir !== undefined) { for (const p of wiz.byDir.get(t.dataset.dir) || []) t.checked ? wiz.on.add(p) : wiz.on.delete(p); syncTicks(); }
}

$("#dlg-body").addEventListener("click", (e) => {
  const b = e.target.closest("[data-wz]");
  if (!b || wiz.step !== "pick") return;
  wiz.on = b.dataset.wz === "all" ? new Set(wiz.files.map((f) => f.path)) : new Set();
  syncTicks();
});

// ------------------------------------------------------------------ choosing folders
// A window over the wizard listing the project's folders on the server, all ticked. Unticked
// folders are left out of the download (they can be added later from Projects).

const allFolders = (n, out = []) => { for (const c of n.children) { out.push(c); allFolders(c, out); } return out; };
const under = (n) => [n.path, ...allFolders(n).map((c) => c.path)];

function folderState(n) {
  const all = under(n);
  const on = all.filter((p) => wiz.fsel.has(p)).length;
  return on === 0 ? "none" : on === all.length ? "all" : "some";
}

/** What is left out: the highest unticked folders. */
function excludeFrom(root) {
  const out = [];
  (function walk(n) { for (const c of n.children) { const s = folderState(c); if (s === "none") out.push(c.path); else if (s === "some") walk(c); } })(root);
  return out;
}

function chosenBytes(root) {
  let left = 0;
  (function walk(n) { for (const c of n.children) { const s = folderState(c); if (s === "none") left += c.size; else if (s === "some") walk(c); } })(root);
  return root.size - left;
}

function scopeText() {
  const root = wiz.folders;
  if (!root || !wiz.exclude.length) return root ? `Every folder, ${human(root.size)}` : "Every folder";
  const n = allFolders(root).length;
  return `${plural(n - allFolders(root).filter((f) => wiz.exclude.some((x) => f.path === x || f.path.startsWith(x + "/"))).length, "folder")} of ${n}, ${human(chosenBytes(root))}. Left out: ${wiz.exclude.join(", ")}`;
}

function folderTreeHtml(n, depth) {
  return `<ul>${n.children.map((c) => {
    const inner = c.children.length ? folderTreeHtml(c, depth + 1) : "";
    const row = `<input type="checkbox" data-fold="${esc(c.path)}" aria-label="Download the ${esc(c.name)} folder">${icon("folder")}<strong>${esc(c.name)}</strong><small>${human(c.size)}</small>`;
    return c.children.length
      ? `<li role="treeitem"><details ${depth === 0 && n.children.length < 10 ? "open" : ""}><summary>${row}</summary>${inner}</details></li>`
      : `<li role="treeitem" class="wz-file wz-leaf"><label>${row}</label></li>`;
  }).join("")}</ul>`;
}

function syncFolderTicks(body) {
  body.querySelectorAll("input[data-fold]").forEach((cb) => {
    const node = wiz.fnodes.get(cb.dataset.fold);
    const s = folderState(node);
    cb.checked = s === "all";
    cb.indeterminate = s === "some";
  });
  const root = wiz.folders;
  const n = allFolders(root).filter((f) => wiz.fsel.has(f.path)).length;
  $("#f-count", body).textContent = `${n} of ${allFolders(root).length} folders ticked, ${human(chosenBytes(root))} to download`;
}

async function foldersDialog() {
  const dlg = $("#dlg2"); const body = $("#dlg2-body");
  body.innerHTML = `<h2 id="dlg2-h">Choose folders</h2><p class="note">Loading ${esc(wiz.p.project.name)}'s folders…</p>`;
  dlg.showModal();
  if (!wiz.folders) {
    try { wiz.folders = await api(`/remote-folders?account_id=${encodeURIComponent(wiz.g.account.id)}&project_id=${encodeURIComponent(wiz.p.project.id)}`); }
    catch (e) { body.innerHTML = `<h2 id="dlg2-h">Choose folders</h2><p class="err" role="alert">${esc(e.message)}</p><div class="dlg-acts"><button class="btn pri" value="cancel">Close</button></div>`; return; }
  }
  const root = wiz.folders;
  wiz.fnodes = new Map(allFolders(root).map((f) => [f.path, f]));
  // Ticked: everything not left out before.
  wiz.fsel = new Set([...wiz.fnodes.keys()].filter((p) => !wiz.exclude.some((x) => p === x || p.startsWith(x + "/"))));
  if (!wiz.fnodes.size) {
    body.innerHTML = `<h2 id="dlg2-h">Choose folders</h2><p class="note">${esc(wiz.p.project.name)} has no folders, only files at the top, so everything is downloaded.</p><div class="dlg-acts"><button class="btn pri" value="cancel">Close</button></div>`;
    return;
  }
  body.innerHTML = `<h2 id="dlg2-h">Choose folders</h2>
    <p class="note">Untick the folders you don't need on this computer. They stay on the server, and you can add them later from Projects. Files at the top of the project always come along.</p>
    <div class="wsel wz-sel"><span id="f-count"></span><button type="button" class="link" data-f2="all">Select all</button><button type="button" class="link" data-f2="none">Clear all</button></div>
    <div class="wz-tree" role="tree" aria-label="Folders">${folderTreeHtml(root, 0)}</div>
    <div class="dlg-acts"><button class="btn" value="cancel">Cancel</button><button class="btn pri" value="done">Use these folders</button></div>`;
  syncFolderTicks(body);
  body.onchange = (e) => {
    const p = e.target.dataset.fold;
    if (p === undefined) return;
    const node = wiz.fnodes.get(p);
    const turnOn = folderState(node) !== "all";
    for (const x of under(node)) turnOn ? wiz.fsel.add(x) : wiz.fsel.delete(x);
    // Ticking a folder inside an unticked one brings its parents, so the path down to it is kept.
    if (turnOn) { let q = p; while (q.includes("/")) { q = q.slice(0, q.lastIndexOf("/")); wiz.fsel.add(q); } }
    syncFolderTicks(body);
  };
  body.onclick = (e) => {
    const b = e.target.closest("[data-f2]");
    if (!b) return;
    wiz.fsel = b.dataset.f2 === "all" ? new Set(wiz.fnodes.keys()) : new Set();
    syncFolderTicks(body);
  };
  body.onsubmit = (e) => {
    const btn = e.submitter;
    if (!btn || btn.value !== "done") return;
    wiz.exclude = excludeFrom(root);
    wiz.report = null;
    const t = $("#wz-scope-text");
    if (t) t.textContent = scopeText();
  };
}

// ------------------------------------------------------------------ steps

async function wizAct(what) {
  wiz.error = "";
  const { g, p } = wiz;
  if (what === "next") { wiz.step = "folder"; wiz.report = null; return wizRender(); }
  if (what === "folders") return foldersDialog();
  if (what === "back") { wiz.step = "where"; return wizRender(); }
  if (what.startsWith("pick:")) {
    const id = what.slice(5);
    const cur = $(`#${id}`).value;
    const f = await invoke("pick_folder", { start: cur || null });
    if (f) { if (id === "wz-parent") wiz.parent = f; else wiz[wiz.kind] = f; }
    return wizRender();
  }
  if (what === "check" || what === "connect") {
    const folder = wizFolder();
    if (!folder) { wiz.error = "Choose a folder first."; return wizRender(); }
    const payload = (dry) => JSON.stringify({ account_id: g.account.id, project_id: p.project.id, folder, dry_run: dry, exclude: wiz.exclude });
    wiz.busy = what === "connect";
    wizRender();
    try {
      // A new folder that turns out to have files in it is really the first choice.
      if (what === "connect" && wiz.kind === "new") {
        const pre = (await api("/connect", { method: "POST", body: payload(true) })).report;
        if (pre.local_only || pre.matched || pre.different.length) {
          wiz.busy = false;
          wiz.error = `${folder} already has files in it. Go back and choose "A folder that already has my files", or pick another name.`;
          return wizRender();
        }
      }
      const res = await api("/connect", { method: "POST", body: payload(what === "check") });
      wiz.busy = false;
      if (what === "check") { wiz.report = res.report; return wizRender(); }
      wiz.ws = res.workspace;
      await load();
      // Files of its own: new to the server, or different from it.
      const st = await api(`/workspaces/${wiz.ws.id}/status`);
      wiz.files = [...st.new.map((f) => ({ ...f, kind: "new" })), ...st.edited.map((f) => ({ ...f, kind: "edited" }))];
      wiz.on = new Set(wiz.files.map((f) => f.path));
      wiz.tree = buildTree(wiz.files);
      wiz.published = null;
      wiz.step = wiz.files.length && !wiz.p.project.is_view ? "ask" : "done";
      return wizRender();
    } catch (e) {
      wiz.busy = false;
      wiz.error = e.message;
      return wizRender();
    }
  }
  if (what === "pick") { wiz.step = "pick"; return wizRender(); }
  if (what === "back-pick") { wiz.step = "pick"; return wizRender(); }
  if (what === "to-msg") { wiz.step = "message"; return wizRender(); }
  if (what === "later" || what === "skip") { wiz.published = null; wiz.step = "done"; return wizRender(); }
  if (what === "publish") {
    const msg = wiz.message.trim();
    if (!msg) { wiz.error = "Say what you changed first, so the team knows what this change is."; return wizRender(); }
    wiz.busy = true;
    wizRender();
    try {
      const r = await api(`/workspaces/${wiz.ws.id}/publish`, { method: "POST", body: JSON.stringify({ message: msg, paths: [...wiz.on], keep_mine: [] }) });
      wiz.busy = false;
      wiz.published = r.change.number;
      wiz.files = wiz.files.filter((f) => !wiz.on.has(f.path));
      wiz.step = "done";
      load();
    } catch (e) {
      wiz.busy = false;
      wiz.error = e.status === 409 ? `Nothing was published: ${e.message} Open ${p.project.name} to sort it out; your files are kept.` : e.message;
    }
    return wizRender();
  }
  if (what === "open") { $("#dlg").close(); return openWork(wiz.ws.id); }
}
