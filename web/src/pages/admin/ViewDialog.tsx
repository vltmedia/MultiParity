import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import type { Branch, Org, OrgStructure, ProjectSummary, Tag, ViewPreview, ViewSource } from '../../api/types';
import { plural, since, size } from '../../lib/format';
import { Dialog, ErrorNote, Loading, useAction, useUi } from '../../components/ui';
import { PlaceSelect, placeBody } from './Structure';

/** One source while it is being edited: pattern lists as one-per-line text. */
type Draft = { key: number; project: string; branch: string; folder: string; include: string; exclude: string; tag: string; put_in: string };

let nextKey = 1;
const blank = (project = ''): Draft => ({ key: nextKey++, project, branch: '', folder: '', include: '', exclude: '', tag: '', put_in: '' });
const lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean);
const toSource = (d: Draft): ViewSource => ({
  project: d.project,
  branch: d.branch || null,
  folder: d.folder.trim(),
  include: lines(d.include),
  exclude: lines(d.exclude),
  tag: d.tag || null,
  put_in: d.put_in.trim(),
});
const fromSource = (s: ViewSource): Draft => ({
  key: nextKey++,
  project: s.project,
  branch: s.branch || '',
  folder: s.folder,
  include: s.include.join('\n'),
  exclude: s.exclude.join('\n'),
  tag: s.tag || '',
  put_in: s.put_in,
});

type Props = {
  /** Editing this view; making a new one when absent. */
  view?: ProjectSummary;
  orgs: Org[];
  /** Preselected organization for a new view. */
  org?: string;
  /** Projects that can be sources (views and archived projects are left out here). */
  projects: ProjectSummary[];
  structures: Record<string, OrgStructure>;
  onClose: () => void;
  onDone: () => void;
};

/** Make or change a view: a read-only project showing files picked from other projects. */
export default function ViewDialog({ view, orgs, org: org0, projects, structures, onClose, onDone }: Props) {
  const { toast } = useUi();
  const { run, busy } = useAction();
  const [name, setName] = useState('');
  const [org, setOrg] = useState(view?.org.id || org0 || orgs[0]?.id || '');
  const [place, setPlace] = useState('');
  const [drafts, setDrafts] = useState<Draft[]>(view ? [] : [blank()]);
  const [err, setErr] = useState('');
  const [loaded, setLoaded] = useState(!view);
  const [loadErr, setLoadErr] = useState<unknown>(undefined);
  const [saved, setSaved] = useState<{ checked_at: string | null; problems: string[] } | null>(null);
  // Branches and tags of each source project, for the pickers.
  const [opts, setOpts] = useState<Record<string, { branches: Branch[]; tags: Tag[] }>>({});
  // Names of the tags saved sources follow, so a deleted one still shows as chosen.
  const [tagNames, setTagNames] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<ViewPreview | null>(null);
  const [previewErr, setPreviewErr] = useState('');
  const [previewing, setPreviewing] = useState(false);

  // The dialog refocuses when onClose changes, so hand it a steady one.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const close = useCallback(() => closeRef.current(), []);

  const loadView = useCallback(() => {
    if (!view) return;
    setLoadErr(undefined);
    api.admin
      .view(view.id)
      .then((v) => {
        setTagNames(Object.fromEntries(v.sources.filter((s) => s.tag).map((s) => [s.tag!, s.tag_name || ''])));
        setDrafts(v.sources.length ? v.sources.map(fromSource) : [blank()]);
        setSaved({ checked_at: v.checked_at, problems: v.problems || [] });
        setLoaded(true);
      })
      .catch(setLoadErr);
  }, [view]);
  useEffect(loadView, [loadView]);

  const pool = projects.filter((p) => p.org.id === org && !p.is_view && !p.archived && p.id !== view?.id);

  const ids = [...new Set(drafts.map((d) => d.project).filter(Boolean))].join(',');
  useEffect(() => {
    for (const id of ids.split(',').filter(Boolean)) {
      if (opts[id]) continue;
      Promise.all([api.project(id), api.tags(id)])
        .then(([p, tags]) => setOpts((o) => ({ ...o, [id]: { branches: p.branches_list.filter((b) => !b.archived), tags } })))
        .catch(() => setOpts((o) => ({ ...o, [id]: { branches: [], tags: [] } })));
    }
  }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps

  // Preview what the view would show, a moment after the last edit.
  const specKey = JSON.stringify(drafts.map(toSource));
  useEffect(() => {
    if (!loaded || !org) return;
    const sources: ViewSource[] = JSON.parse(specKey);
    if (!sources.length || sources.some((s) => !s.project)) {
      setPreview(null);
      setPreviewErr('');
      return;
    }
    let live = true;
    setPreviewing(true);
    const t = setTimeout(() => {
      api.admin
        .previewView(org, sources, view?.id)
        .then((p) => { if (live) { setPreview(p); setPreviewErr(''); } })
        .catch((e) => { if (live) { setPreview(null); setPreviewErr(e?.message || 'The preview could not be worked out.'); } })
        .finally(() => live && setPreviewing(false));
    }, 450);
    return () => { live = false; clearTimeout(t); };
  }, [specKey, org, loaded, view?.id]);

  const set = (key: number, patch: Partial<Draft>) => setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  async function save() {
    setErr('');
    if (!view && !name.trim()) return setErr('Give the view a name.');
    if (!org) return setErr('Choose which organization the view belongs to.');
    if (drafts.some((d) => !d.project)) return setErr('Choose a project for every source, or remove the empty one.');
    const sources = drafts.map(toSource);
    if (view) {
      const r = await run('save', 'save the view', () => api.admin.updateView(view.id, sources));
      if (!r) return;
      toast(r.view_change ? `Saved. ${view.name} now shows ${plural(r.file_count, 'file')}.` : `Saved. ${view.name} shows the same files as before.`);
    } else {
      const pl = placeBody(place);
      const r = await run('save', 'make the view', () => api.admin.createView(org, { name: name.trim(), client: pl.client || undefined, production: pl.production || undefined, sources }));
      if (!r) return;
      toast(`Made ${r.name}, a read-only view with ${plural(r.file_count, 'file')}. Give people access to it on the Policies page.`);
    }
    onDone();
  }

  const st = structures[org];
  const hasPlaces = (st?.clients.length || 0) + (st?.productions.length || 0) > 0;
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name || 'this project';

  return (
    <Dialog title={view ? `What ${view.name} shows` : 'New view'} onClose={close} className="viewed">
      {!loaded && loadErr === undefined && <Loading what="Loading the view" />}
      {loadErr !== undefined && <ErrorNote error={loadErr} doing="load the view" retry={loadView} />}
      {loaded && (
        <div className="vw">
          <div className="vw-form">
            {!view && (
              <>
                <p className="fine">
                  A view is a read-only project made of files from other projects: say a production's finished cuts for people who should see them but not the work in progress. The server keeps it up to date as people publish.
                </p>
                <label className="field">
                  <span>Name</span>
                  <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Rimefall deliverables" />
                </label>
                {orgs.length > 1 && (
                  <label className="field">
                    <span>Organization</span>
                    <select className="select" value={org} onChange={(e) => { setOrg(e.target.value); setDrafts([blank()]); setPlace(''); }}>
                      {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </select>
                  </label>
                )}
                {hasPlaces && (
                  <label className="field">
                    <span>File under</span>
                    <PlaceSelect s={st} value={place} onChange={setPlace} />
                  </label>
                )}
              </>
            )}
            {view && saved && saved.problems.length > 0 && (
              <div className="notice hold">
                <b>Some of it can't be shown right now.</b>
                <ul className="vw-list">{saved.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
              </div>
            )}
            {view && saved?.checked_at && <p className="fine">Last brought up to date {since(saved.checked_at)}. It updates by itself whenever a source changes.</p>}

            {drafts.map((d, i) => {
              const o = opts[d.project];
              const main = o?.branches.find((b) => !b.parent_id);
              return (
                <fieldset key={d.key} className="vw-src">
                  <legend>{drafts.length > 1 ? `From project ${i + 1}` : 'From'}</legend>
                  <div className="vw-row">
                    <label className="field grow">
                      <span>Project</span>
                      <select className="select" value={d.project} onChange={(e) => set(d.key, { project: e.target.value, branch: '', tag: '' })}>
                        <option value="">Choose a project</option>
                        {pool.map((p) => <option key={p.id} value={p.id}>{p.production ? `${p.production.name} › ${p.name}` : p.name}</option>)}
                      </select>
                    </label>
                    {d.project && o && o.branches.length > 1 && (
                      <label className="field">
                        <span>Branch</span>
                        <select className="select" value={d.branch} onChange={(e) => set(d.key, { branch: e.target.value })}>
                          <option value="">{main ? `${main.name} (main)` : 'Main branch'}</option>
                          {o.branches.filter((b) => b.parent_id).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                        </select>
                      </label>
                    )}
                  </div>
                  <label className="field">
                    <span>Folder</span>
                    <input className="input" value={d.folder} onChange={(e) => set(d.key, { folder: e.target.value })} placeholder="exports/final" spellCheck={false} />
                    <small className="fine">Everything inside it comes along, subfolders too. Leave it empty for the whole project.</small>
                  </label>
                  <label className="field">
                    <span>Only files tagged</span>
                    <select className="select" value={d.tag} onChange={(e) => set(d.key, { tag: e.target.value })} disabled={!d.project}>
                      <option value="">No tag needed</option>
                      {(o?.tags || []).map((t) => <option key={t.id} value={t.id}>{t.group ? `${t.group}: ${t.name}` : t.name}</option>)}
                      {d.tag && o && !o.tags.some((t) => t.id === d.tag) && <option value={d.tag}>{tagNames[d.tag] || 'A tag'} (deleted)</option>}
                    </select>
                    <small className="fine">
                      {d.tag ? 'A file shows up once it, or a folder it is in, has this tag, and leaves when the tag comes off.' : 'Without a tag, the folder and patterns decide.'}
                    </small>
                  </label>
                  <div className="vw-row">
                    <label className="field grow">
                      <span>Only files matching</span>
                      <textarea className="textarea mono" rows={3} value={d.include} onChange={(e) => set(d.key, { include: e.target.value })} placeholder={'*.mov\n*_approved.*'} spellCheck={false} />
                      <small className="fine">One per line. Empty: everything in the folder.</small>
                    </label>
                    <label className="field grow">
                      <span>Ignore</span>
                      <textarea className="textarea mono" rows={3} value={d.exclude} onChange={(e) => set(d.key, { exclude: e.target.value })} placeholder={'*.tmp\nold/'} spellCheck={false} />
                      <small className="fine">One per line. These are left out even when they match.</small>
                    </label>
                  </div>
                  <label className="field">
                    <span>Put them in</span>
                    <input className="input" value={d.put_in} onChange={(e) => set(d.key, { put_in: e.target.value })} placeholder="The view's top level" spellCheck={false} />
                    <small className="fine">A folder in the view, handy when it shows several projects.</small>
                  </label>
                  {drafts.length > 1 && (
                    <div className="vw-acts">
                      <button type="button" className="btn sm" data-ic="x" onClick={() => setDrafts((ds) => ds.filter((x) => x.key !== d.key))}>
                        Remove {d.project ? nameOf(d.project) : 'this source'}
                      </button>
                    </div>
                  )}
                </fieldset>
              );
            })}
            <div className="vw-acts start">
              <button type="button" className="btn sm" data-ic="plus" onClick={() => setDrafts((ds) => [...ds, blank()])} disabled={drafts.length >= 20}>
                Add files from another project
              </button>
            </div>
            <details className="vw-help">
              <summary>How patterns work</summary>
              <ul className="vw-list">
                <li><code>renders</code> or <code>*.mov</code>: a name, found at any depth. A folder that matches brings everything in it.</li>
                <li><code>cuts/approved/</code> or <code>/cuts/*.mov</code>: a path from the folder above. <code>*</code> stays inside one name, <code>**</code> crosses folders.</li>
                <li><code>re:_v\d+\.mov$</code>: a regular expression, matched against the path inside the folder.</li>
                <li>Upper and lower case don't matter.</li>
              </ul>
            </details>
          </div>

          <aside className="vw-preview" aria-live="polite" aria-busy={previewing}>
            <h3>What it will show</h3>
            {!preview && !previewErr && <p className="fine">{drafts.some((d) => !d.project) ? 'Choose a project to see which files the view picks.' : 'Working it out…'}</p>}
            {previewErr && <div className="notice bad">{previewErr}</div>}
            {preview && (
              <>
                <p className="vw-count">
                  <b>{plural(preview.count, 'file')}</b>, {size(preview.size)}
                  {previewing && <span className="fine"> (updating)</span>}
                </p>
                {preview.names.length > 1 && (
                  <ul className="vw-list fine">
                    {preview.names.map((n, i) => <li key={i}>{plural(preview.per_source[i] || 0, 'file')} from {n}</li>)}
                  </ul>
                )}
                {preview.problems.length > 0 && (
                  <div className="notice hold"><ul className="vw-list">{preview.problems.map((p, i) => <li key={i}>{p}</li>)}</ul></div>
                )}
                {preview.clashes.length > 0 && (
                  <div className="notice hold">
                    <b>{plural(preview.clashes.length, 'file')} would land on the same path.</b> The first source wins; use Put them in to keep both.
                    <ul className="vw-list">
                      {preview.clashes.slice(0, 5).map((c) => <li key={c.path}><code>{c.path}</code>: from {c.shown_from}, not {c.left_out_from}</li>)}
                    </ul>
                  </div>
                )}
                {preview.count === 0 && !preview.problems.length && <p className="fine">Nothing matches yet. Check the folder name, and loosen the patterns or the tag.</p>}
                {preview.files.length > 0 && (
                  <ul className="vw-files">
                    {preview.files.map((f) => (
                      <li key={f.path} title={`From ${preview.names[f.source]}: ${f.from}`}>
                        <span className="vw-path">{f.path}</span>
                        <span className="fine">{size(f.size)}</span>
                      </li>
                    ))}
                    {preview.count > preview.files.length && <li className="fine">and {plural(preview.count - preview.files.length, 'more file')}</li>}
                  </ul>
                )}
              </>
            )}
          </aside>
        </div>
      )}
      {err && <div className="notice bad">{err}</div>}
      <div className="actions">
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn pri" onClick={save} disabled={busy === 'save' || !loaded}>
          {busy === 'save' ? 'Saving' : view ? 'Save' : 'Make view'}
        </button>
      </div>
    </Dialog>
  );
}
