// MultiParity desktop: opening a project from a link someone sent.
// A server's /open/p/<id> page hands the app `multiparity://open?server=<address>&project=<id>`.
// The project opens in Your work when it is synced here, or in Sync to this computer when it is
// not. Without an account on that server, the Accounts page asks to sign in first and the link
// opens afterwards. Uses helpers from app.js, work.js and wizard.js.
"use strict";

const links = { pending: null };

const hostOf = (s) => String(s || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `{server, project}` from a link, or null when it is not one of ours. */
function parseLink(raw) {
  let u;
  try { u = new URL(raw); } catch (_) { return null; }
  if (u.protocol !== "multiparity:") return null;
  // multiparity://open?… (host "open") and multiparity:open?… both work.
  const what = (u.hostname || u.pathname.replace(/^\/+/, "")).toLowerCase();
  if (what !== "open") return null;
  const server = u.searchParams.get("server") || "";
  const project = u.searchParams.get("project") || "";
  if (!/^https?:\/\/[^\s/]+/i.test(server) || !UUID.test(project)) return null;
  return { server: server.replace(/\/+$/, ""), project };
}

/** Every row for the project, the link's server first. */
function rowsFor(link) {
  const out = [];
  for (const g of state.groups) for (const p of g.projects) {
    if (p.project.id === link.project) out.push({ g, p, ws: p.workspaces[0] || null });
  }
  return out.sort((a, b) => Number(hostOf(b.g.account.server) === hostOf(link.server)) - Number(hostOf(a.g.account.server) === hostOf(link.server)));
}

async function openLink(link) {
  // Fresh lists: the project may have been shared a moment ago.
  if (!state.accounts.length || !rowsFor(link).length) await load();
  const hits = rowsFor(link);
  const synced = hits.find((h) => h.ws);
  if (synced) {
    showView("projects");
    return openWork(synced.ws.id);
  }
  if (hits.length) {
    showView("projects");
    const { g, p } = hits[0];
    state.open = `${g.account.id}:${p.project.id}`;
    renderProjects();
    return syncWizard(g, p);
  }
  const host = hostOf(link.server);
  const signedIn = state.accounts.some((a) => hostOf(a.server) === host);
  if (!signedIn) {
    // Sign in first; the link opens once the account is added.
    links.pending = link;
    showView("accounts");
    const form = $("#login");
    form.elements.server.value = link.server;
    const err = $("#login-err");
    err.textContent = "";
    let note = $("#login-note");
    if (!note) {
      note = document.createElement("p");
      note.id = "login-note";
      note.className = "notice";
      form.insertBefore(note, form.querySelector("label"));
    }
    note.textContent = `Someone sent you a project on ${host}. Sign in to it here and the project opens.`;
    note.hidden = false;
    form.elements.email.focus();
    return;
  }
  links.pending = null;
  showView("projects");
  dialog(`<h2>You can't open that project yet</h2>
    <p class="note">Your account on ${esc(host)} can't see the project in the link. It may be for someone else, or you haven't been given access yet. Ask whoever sent it to add you, then open the link again.</p>
    <div class="dlg-acts"><button class="btn pri" value="cancel">Close</button></div>`, () => {});
}

async function takeLinks() {
  if (!tauri) return;
  let urls = [];
  try { urls = await tauri.invoke("take_links"); } catch (_) { return; }
  // Only the newest one: opening several projects at once helps nobody.
  const link = urls.map(parseLink).filter(Boolean).pop();
  if (urls.length && !link) toast("That link isn't a MultiParity project link.", true);
  if (link) openLink(link);
}

// After signing in from a link, open it.
$("#login").addEventListener("submit", () => {
  if (!links.pending) return;
  const want = links.pending;
  let tries = 0;
  const wait = setInterval(() => {
    tries += 1;
    if (state.accounts.some((a) => hostOf(a.server) === hostOf(want.server)) || tries > 40) {
      clearInterval(wait);
      const note = $("#login-note");
      if (note) note.hidden = true;
      if (links.pending === want) { links.pending = null; if (tries <= 40) openLink(want); }
    }
  }, 250);
});

if (window.__TAURI__ && window.__TAURI__.event) window.__TAURI__.event.listen("open-link", takeLinks);
// A link that started the app waits until the page is ready.
setTimeout(takeLinks, 400);
// For trying links in a browser during development: ?link=multiparity://open?...
{
  const dev = !tauri && new URLSearchParams(location.search).get("link");
  if (dev) setTimeout(() => { const l = parseLink(dev); if (l) openLink(l); }, 800);
}
