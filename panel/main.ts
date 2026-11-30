import { connectHost, type GuestItem } from '@openchamber/sdk';
import { applyHostReady, GUEST_UI_LOOK_CSS, mountSearchField } from '@openchamber/sdk/ui';
import type { SearchRequest, SearchResponse, SearchHit, StatusResponse, ToolStatus, PreviewResponse, SymbolEngine, SymbolProvider } from '../shared/protocol';

const root = document.getElementById('app');
if (!root) throw new Error('Panel container not found');
const app: HTMLElement = root;
const style = document.createElement('style');
style.textContent = GUEST_UI_LOOK_CSS;
document.head.append(style);
const host = connectHost();
type Group = SearchRequest['group'];
type Scope = SearchRequest['scope'];
type Filter = NonNullable<SearchRequest['filter']>;
type Saved = { query: string; scope: Scope };
type Mode = 'navigation' | 'text';
const labels: Record<Group, string> = { files: 'Files', symbols: 'Symbols', text: 'Text' };
const saved = new Map<string, Saved>();
let directory: string | null = null;
let query = '';
let mode: Mode = 'navigation';
let symbolEngine: SymbolEngine = 'auto';
let scope: Scope = 'project';
let filter: Filter | undefined;
let deviceStorage = false;
let sessionId: string | null = null;
let status: StatusResponse | null = null;
let statusError = '';
let indexing = false;
let version = 0;
let contextVersion = 0;
let directoryVersion = 0;
let statusVersion = 0;
let previewVersion = 0;
let activeIds: string[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let data: Partial<Record<Group, SearchResponse | 'loading'>> = {};
let selected: SearchHit | null = null;
let preview: PreviewResponse | 'loading' | { error: string } | null = null;
let copyMessage = '';
let addingToChat = false;
let readyItemFingerprint = '';
let suppressReadyItem = false;
let receivedReady = false;
let mobileDevice = true;
let storageLoaded = false;
let storagePromise: Promise<void> | null = null;
let storageWrites = Promise.resolve();
let storageDirty = false;
let persistable = true;
let protectedSelection = false;
let idCounter = 0;
const collapsed = new Set<string>();
const storageKey = 'project-search.worktrees.v1';

function element(tag: string, className = '', text?: string): HTMLElement {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
function button(label: string, action: () => void, className = 'small-button'): HTMLButtonElement {
  const el = document.createElement('button'); el.type = 'button'; el.className = className; el.textContent = label; el.addEventListener('click', action); return el;
}
function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function focusInputOnDesktop() { if (receivedReady && !mobileDevice) input?.focus(); }
async function request<T>(path: string, body: unknown): Promise<T> {
  const result = await host.serviceRequest({ method: 'POST', path, body: JSON.stringify(body) });
  let value: unknown;
  try { value = JSON.parse(result.body); } catch { throw new Error(`Service returned an invalid response (${result.status}).`); }
  if (result.status < 200 || result.status >= 300) {
    throw new Error(value && typeof value === 'object' && 'message' in value ? String(value.message) : `Service error (${result.status}).`);
  }
  return value as T;
}
function remember() {
  if (!directory || !persistable) return;
  saved.delete(directory); saved.set(directory, { query: query.slice(0, 2048), scope });
  while (saved.size > 20) saved.delete(saved.keys().next().value!);
  storageDirty = true;
  flushStorage();
}
function flushStorage() {
  if (!deviceStorage || !storageLoaded || !storageDirty) return;
  storageDirty = false;
  const entries = Array.from(saved, ([key, value]) => ({ directory: key, query: value.query, scope: value.scope }));
  storageWrites = storageWrites.then(() => host.storage.set(storageKey, entries, { scope: 'device' })).catch(() => {});
}
function loadStorage(): Promise<void> {
  if (!deviceStorage || storageLoaded) return Promise.resolve();
  if (storagePromise) return storagePromise;
  storagePromise = host.storage.get(storageKey, { scope: 'device' }).then((value) => {
    if (Array.isArray(value)) for (const entry of value.slice(-20)) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.directory === 'string' && typeof entry.query === 'string' && (entry.scope === 'project' || entry.scope === 'all') && !saved.has(entry.directory)) {
        saved.set(entry.directory, { query: entry.query.slice(0, 2048), scope: entry.scope });
      }
    }
  }).catch(() => {}).finally(() => { storageLoaded = true; storagePromise = null; flushStorage(); });
  return storagePromise;
}
function invalidate() {
  version++; previewVersion++; clearTimeout(timer);
  for (const id of activeIds) void request('/cancel', { id }).catch(() => {});
  activeIds = []; data = {}; selected = null; preview = null; copyMessage = ''; addingToChat = false;
}
function schedule(immediate = false) {
  invalidate(); renderResults();
  if (!directory || !query.trim()) return;
  const current = version;
  timer = setTimeout(() => {
    if (current !== version || !directory) return;
    const target = directory;
    for (const group of (mode === 'text' ? ['text'] : ['files', 'symbols']) as Group[]) {
      const id = `${Date.now().toString(36)}-${++idCounter}`;
      activeIds.push(id); data[group] = 'loading';
      const payload: SearchRequest = { id, directory: target, query, scope, group, ...(filter ? { filter } : {}), ...(group === 'symbols' ? { symbolEngine } : {}) };
      void request<SearchResponse>('/search', payload).then((result) => {
        if (current === version && target === directory) { data[group] = result; renderResults(); }
      }).catch((error) => {
        if (current === version && target === directory) { data[group] = { state: 'error', results: [], message: message(error) }; renderResults(); }
      }).finally(() => { activeIds = activeIds.filter((active) => active !== id); });
    }
    renderResults();
  }, immediate ? 0 : 140);
}
async function refreshStatus() {
  if (!directory) return;
  const target = directory; const seq = ++statusVersion; statusError = ''; renderResults();
  try { const result = await request<StatusResponse>('/status', { directory: target }); if (seq === statusVersion && directory === target) status = result; }
  catch (error) { if (seq === statusVersion && directory === target) { status = null; statusError = message(error); } }
  if (seq === statusVersion && directory === target) renderResults();
}
async function updateIndex() {
  if (!directory || indexing) return;
  const target = directory; const targetVersion = directoryVersion; indexing = true; renderResults();
  let failure = '';
  try { const result = await request<ToolStatus>('/index', { directory: target }); if (result.state === 'error') failure = result.message || 'Index update failed.'; }
  catch (error) { failure = message(error); }
  finally {
    indexing = false;
    if (target === directory && targetVersion === directoryVersion) {
      await refreshStatus();
      if (target !== directory || targetVersion !== directoryVersion) return;
      if (failure) statusError = failure;
      schedule(true);
    } else renderResults();
  }
}
function changeDirectory(next: string | null) {
  if (next === directory) return;
  remember(); directory = next; contextVersion++; directoryVersion++; statusVersion++; invalidate(); status = null; statusError = ''; filter = undefined;
  const state = next ? saved.get(next) : undefined; query = state?.query ?? ''; scope = state?.scope ?? 'project'; persistable = true; protectedSelection = false;
  syncControls(); renderResults(); if (next) void refreshStatus();
  const context = contextVersion;
  void loadStorage().then(() => {
    if (context !== contextVersion || directory !== next || !next) return;
    const restored = saved.get(next);
    if (restored) { query = restored.query; scope = restored.scope; syncControls(); schedule(true); }
  });
}
function acceptItem(item: GuestItem | null) {
  if (!item || (item.kind !== 'selection' && item.kind !== 'file')) return;
  if (item.directory) changeDirectory(item.directory);
  contextVersion++;
  if (item.kind === 'selection') { query = item.text; mode = 'text'; filter = undefined; persistable = false; protectedSelection = true; }
  else { query = ''; filter = { path: item.path, kind: item.isDirectory ? 'directory' : 'file' }; persistable = false; protectedSelection = false; }
  syncControls(); schedule(true); focusInputOnDesktop();
}
const panel = element('div', 'panel');
const form = element('div', 'search-area');
const searchWrap = element('div', 'search-wrap');
const searchField = mountSearchField(searchWrap, {
  value: query,
  label: 'Search project',
  onChange: (value) => {
    contextVersion++; query = value; if (!query) protectedSelection = false; persistable = !protectedSelection;
    syncSearchField(); remember(); schedule();
  },
});
const input = searchWrap.querySelector<HTMLInputElement>('[role="searchbox"]');
if (!input) throw new Error('Search field input not found');
searchWrap.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && (event.isComposing || event.keyCode === 229)) event.stopPropagation();
}, true);
const modeRow = element('div', 'mode-row'); modeRow.setAttribute('role', 'group'); modeRow.setAttribute('aria-label', 'Search mode');
const modeButtons = new Map<Mode, HTMLButtonElement>();
for (const [value, label] of [['navigation', 'Files & Symbols'], ['text', 'Text']] as const) {
  const control = button(label, () => {
    if (mode === value) return;
    contextVersion++; mode = value; syncControls(); schedule(true); focusInputOnDesktop();
  }, 'mode-button');
  modeButtons.set(value, control); modeRow.append(control);
}
const scopeRow = element('div', 'scope-row');
const scopeLabel = element('label', 'scope-label', 'Search in'); scopeLabel.setAttribute('for', 'scope');
const select = document.createElement('select'); select.id = 'scope'; select.setAttribute('aria-label', 'Search scope');
for (const [value, label] of [['project', 'Project'], ['all', 'All files']]) { const option = document.createElement('option'); option.value = value; option.textContent = label; select.append(option); }
scopeRow.append(scopeLabel, select);
const filterArea = element('div', 'filter-area');
form.append(searchWrap, modeRow, scopeRow, filterArea);
const content = element('div', 'content');
panel.append(form, content); app.append(panel);
function syncControls() {
  syncSearchField(); select.value = scope; filterArea.replaceChildren();
  for (const [value, control] of modeButtons) control.setAttribute('aria-pressed', String(mode === value));
  if (filter) {
    const label = element('span', 'filter-label', `${filter.kind === 'file' ? 'File' : 'Folder'}: ${filter.path}`);
    const clear = button('Clear', () => { contextVersion++; filter = undefined; syncControls(); schedule(true); focusInputOnDesktop(); });
    clear.setAttribute('aria-label', 'Clear file or folder filter'); filterArea.append(label, clear);
  }
}
function syncSearchField() {
  searchField.update({ value: query, placeholder: mode === 'text' ? 'Search text' : 'Search files and symbols' });
}
select.addEventListener('change', () => { contextVersion++; scope = select.value === 'all' ? 'all' : 'project'; remember(); schedule(true); });
function hitButton(group: Group, hit: SearchHit, detail?: string): HTMLButtonElement {
  const btn = button('', () => void openPreview(hit), 'hit');
  btn.dataset.hitKey = JSON.stringify([group, hit.path, hit.line ?? null, hit.column ?? null, hit.name ?? null, hit.kind ?? null, hit.snippet ?? null]);
  const primary = element('span', 'hit-title', hit.name || hit.path.split('/').pop() || hit.path);
  if (group === 'symbols' && hit.kind) primary.append(element('span', 'hit-kind', hit.kind));
  const path = element('span', 'hit-path', `${hit.path}${hit.line ? `:${hit.line}` : ''}`);
  btn.append(primary, path);
  if (detail) {
    const snippet = element('span', 'hit-snippet');
    let offset = 0;
    if (group === 'text') for (const range of hit.matchRanges ?? []) {
      if (!Number.isInteger(range.start) || !Number.isInteger(range.end) || range.start < offset || range.end <= range.start || range.end > detail.length) continue;
      snippet.append(document.createTextNode(detail.slice(offset, range.start)));
      snippet.append(element('mark', '', detail.slice(range.start, range.end)));
      offset = range.end;
    }
    snippet.append(document.createTextNode(detail.slice(offset))); btn.append(snippet);
  }
  if (selected === hit) btn.classList.add('selected');
  return btn;
}
function symbolProvider(result?: SearchResponse): SymbolProvider | undefined {
  return symbolEngine === 'auto' ? result?.symbolProvider ?? status?.symbolProvider : symbolEngine;
}
function providerName(provider: SymbolProvider): string { return provider === 'codegraph' ? 'CodeGraph' : 'ast-index'; }
function describeTool(group: Group, result?: SearchResponse): ToolStatus | undefined {
  if (result) return result;
  if (group !== 'symbols') return status?.rg;
  return symbolProvider() === 'codegraph' ? status?.codeGraph : status?.astIndex;
}
function toolNotice(group: Group, tool: ToolStatus, provider?: SymbolProvider): HTMLElement | null {
  if (tool.state === 'ready') return null;
  const wrap = element('div', 'notice');
  if (group === 'symbols' && provider === 'codegraph') {
    wrap.append(element('div', 'tool-message', tool.message || 'CodeGraph is unavailable for this worktree.'));
    wrap.append(button('Check again', () => { void refreshStatus(); schedule(true); }));
  } else if (tool.state === 'missing') {
    wrap.append(element('div', '', group === 'symbols' ? 'ast-index is not installed.' : 'ripgrep is not installed.'));
    wrap.append(element('code', 'install', group === 'symbols' ? 'brew install defendend/ast-index/ast-index' : 'brew install ripgrep'));
    wrap.append(button('Check again', () => { void refreshStatus(); schedule(true); }));
  } else if (tool.state === 'no-index' && group === 'symbols') {
    wrap.append(element('div', '', 'No index for this worktree.'));
    const create = button(indexing ? 'Creating index…' : 'Create index', () => void updateIndex()); create.disabled = indexing; wrap.append(create);
  } else {
    wrap.append(element('div', '', tool.message || 'Search is unavailable.'));
    wrap.append(button('Retry', () => { void refreshStatus(); schedule(true); }));
  }
  return wrap;
}
function section(group: Group): HTMLElement {
  const section = element('section', 'group'); const head = element('div', 'group-head');
  const heading = element('h2', '', labels[group]); head.append(heading);
  const result = data[group];
  const resolved = result && result !== 'loading' ? result : undefined;
  const provider = group === 'symbols' ? symbolProvider(resolved) : undefined;
  if (result && result !== 'loading' && result.state === 'ready') head.append(element('span', 'count', `${result.results.length}${result.truncated ? '+' : ''}`));
  if (group === 'symbols' && provider === 'ast-index' && describeTool(group, resolved)?.state === 'ready') { const update = button(indexing ? 'Updating…' : 'Update index', () => void updateIndex(), 'text-button'); update.disabled = indexing; head.append(update); }
  section.append(head);
  if (group === 'symbols') {
    const controls = element('div', 'symbol-controls');
    const label = element('label', 'scope-label', 'Search with'); label.setAttribute('for', 'symbol-engine');
    const engine = document.createElement('select'); engine.id = 'symbol-engine'; engine.setAttribute('aria-label', 'Symbol search engine');
    const automatic = (symbolEngine === 'auto' ? resolved?.symbolProvider : undefined) ?? status?.symbolProvider;
    for (const [value, name] of [['auto', automatic ? `Auto (${providerName(automatic)})` : 'Auto'], ['codegraph', 'CodeGraph'], ['ast-index', 'ast-index']] as const) {
      const option = document.createElement('option'); option.value = value; option.textContent = name; engine.append(option);
    }
    engine.value = symbolEngine;
    engine.addEventListener('change', () => { symbolEngine = engine.value as SymbolEngine; contextVersion++; schedule(true); });
    controls.append(label, engine); section.append(controls);
  }
  const tool = describeTool(group, resolved);
  const notice = tool && toolNotice(group, tool, provider); if (notice) { section.append(notice); return section; }
  if (group === 'symbols' && provider === 'codegraph') {
    const graphStatus = status?.codeGraph;
    const stale = resolved ? (resolved.stale ? resolved : undefined) : graphStatus?.stale ? graphStatus : undefined;
    if (stale) section.append(element('p', 'notice stale-notice tool-message', stale.message || 'CodeGraph index may be out of date.'));
  }
  if (!query.trim()) { section.append(element('p', 'empty', 'Enter a search to see results.')); return section; }
  if (!result || result === 'loading') { section.append(element('p', 'empty', 'Searching…')); return section; }
  if (result.state !== 'ready') { section.append(element('p', 'empty', result.message || 'Search is unavailable.')); return section; }
  if (!result.results.length) { section.append(element('p', 'empty', 'No matches.')); return section; }
  if (group !== 'text') {
    for (const hit of [...result.results].sort ( (a, b) => Number(!!b.exact) - Number(!!a.exact))) section.append(hitButton(group, hit, hit.snippet));
  } else {
    const byPath = new Map<string, SearchHit[]>();
    for (const hit of result.results) { const hits = byPath.get(hit.path) ?? []; hits.push(hit); byPath.set(hit.path, hits); }
    for (const [path, hits] of byPath) {
      const details = document.createElement('details'); details.className = 'file-group'; details.open = !collapsed.has(path);
      details.addEventListener('toggle', () => { if (details.open) collapsed.delete(path); else collapsed.add(path); });
      const summary = document.createElement('summary'); summary.textContent = `${path} · ${hits.length}`; details.append(summary);
      for (const hit of hits) details.append(hitButton(group, hit, hit.snippet)); section.append(details);
    }
  }
  if (result.truncated) section.append(element('p', 'result-note', 'Showing limited results.'));
  return section;
}
async function openPreview(hit: SearchHit) {
  if (!directory) return;
  const target = directory; const requestVersion = version; const seq = ++previewVersion;
  selected = hit; preview = 'loading'; copyMessage = ''; addingToChat = false; renderResults();
  content.querySelector<HTMLElement>('.preview-title')?.focus();
  try { const result = await request<PreviewResponse>('/preview', { directory: target, path: hit.path, ...(hit.line ? { line: hit.line } : {}) }); if (seq === previewVersion && requestVersion === version && target === directory) preview = result; }
  catch (error) { if (seq === previewVersion && requestVersion === version && target === directory) preview = { error: message(error) }; }
  if (seq === previewVersion && requestVersion === version && target === directory) renderResults();
}
function previewPanel(): HTMLElement {
  const box = element('section', 'preview');
  const head = element('div', 'preview-head'); const title = element('h2', 'preview-title', 'Preview'); title.tabIndex = -1; head.append(title);
  const close = button('Close', () => {
    const key = content.querySelector<HTMLElement>('.hit.selected')?.dataset.hitKey;
    previewVersion++; selected = null; preview = null; copyMessage = ''; addingToChat = false; renderResults();
    if (key) Array.from(content.querySelectorAll<HTMLButtonElement>('.hit')).find((hit) => hit.dataset.hitKey === key)?.focus();
    else focusInputOnDesktop();
  }, 'text-button');
  close.dataset.previewControl = 'close'; head.append(close);
  box.append(head); if (!selected) return box;
  box.append(element('div', 'preview-path', `${selected.path}${selected.line ? `:${selected.line}` : ''}`));
  const actions = element('div', 'preview-actions');
  const copy = button('Copy path', () => { const hit = selected; const seq = previewVersion; if (!hit) return; void host.writeClipboard(hit.path).then(() => { if (seq === previewVersion) { copyMessage = 'Path copied.'; renderResults(); } }).catch(() => { if (seq === previewVersion) { copyMessage = 'Could not copy path.'; renderResults(); } }); });
  copy.dataset.previewControl = 'copy'; actions.append(copy);
  const add = button('Add to chat', () => {
    const hit = selected; const session = sessionId; const seq = previewVersion;
    if (!hit || !session || addingToChat) return;
    addingToChat = true; copyMessage = ''; renderResults();
    const text = `${hit.path}${hit.line ? `:${hit.line}` : ''}`;
    void host.compose({ text, mode: 'append' }).then(() => {
      if (seq === previewVersion && sessionId === session) { addingToChat = false; copyMessage = 'Added to chat draft.'; renderResults(); }
    }).catch(() => {
      if (seq === previewVersion && sessionId === session) { addingToChat = false; copyMessage = 'Could not add to chat draft.'; renderResults(); }
    });
  });
  add.dataset.previewControl = 'add'; add.disabled = !sessionId || addingToChat;
  if (!sessionId) add.title = 'Open a chat to add this path.';
  actions.append(add);
  const feedback = element('span', 'copy-status', copyMessage || (!sessionId ? 'Open a chat to add this path.' : ''));
  feedback.setAttribute('role', 'status'); actions.append(feedback); box.append(actions);
  if (preview === 'loading') box.append(element('p', 'empty', 'Loading preview…'));
  else if (preview && 'error' in preview) box.append(element('p', 'notice', preview.error));
  else if (preview) {
    const loaded = preview;
    const code = element('div', 'code'); code.setAttribute('aria-label', 'Read-only file preview');
    loaded.lines.forEach((line, index) => {
      const number = loaded.startLine + index;
      const row = element('div', `code-line${number === selected?.line ? ' current' : ''}`);
      row.append(element('span', 'line-number', String(number)), element('span', 'line-content', line || ' ')); code.append(row);
    }); box.append(code);
  }
  return box;
}
function renderResults() {
  const active = document.activeElement as HTMLElement | null;
  const focusKey = active?.classList.contains('hit') ? active.dataset.hitKey : undefined;
  const previewFocused = active?.classList.contains('preview-title');
  const previewControl = active?.dataset.previewControl;
  const engineFocused = active?.id === 'symbol-engine';
  content.replaceChildren();
  if (!directory) { content.append(element('p', 'empty', 'Select a worktree to search.')); return; }
  if (statusError) { const error = element('div', 'notice status-error', `Tool operation failed: ${statusError}`); error.append(button('Retry', () => { void refreshStatus(); schedule(true); })); content.append(error); }
  if (selected) content.append(previewPanel());
  const list = element('div', 'results');
  const files = data.files; const symbols = data.symbols;
  const filesExact = files && files !== 'loading' && files.state === 'ready' && files.results.some((hit) => hit.exact);
  const symbolsExact = symbols && symbols !== 'loading' && symbols.state === 'ready' && symbols.results.some((hit) => hit.exact);
  const order: Group[] = mode === 'text' ? ['text'] : symbolsExact && !filesExact ? ['symbols', 'files'] : ['files', 'symbols'];
  for (const group of order) list.append(section(group)); content.append(list);
  if (focusKey) Array.from(content.querySelectorAll<HTMLButtonElement>('.hit')).find((hit) => hit.dataset.hitKey === focusKey)?.focus({ preventScroll: true });
  else if (previewFocused) content.querySelector<HTMLElement>('.preview-title')?.focus({ preventScroll: true });
  else if (previewControl) Array.from(content.querySelectorAll<HTMLButtonElement>('[data-preview-control]')).find((control) => control.dataset.previewControl === previewControl)?.focus({ preventScroll: true });
  else if (engineFocused) content.querySelector<HTMLSelectElement>('#symbol-engine')?.focus({ preventScroll: true });
}
app.addEventListener('keydown', (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Enter' && event.target === input) {
    const first = Array.from(content.querySelectorAll<HTMLButtonElement>('.hit')).find((hit) => hit.offsetParent !== null);
    if (first) { event.preventDefault(); first.click(); }
    return;
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  if (event.target !== input && !(event.target instanceof HTMLElement && event.target.classList.contains('hit'))) return;
  const hits = Array.from(content.querySelectorAll<HTMLButtonElement>('.hit')).filter((hit) => hit.offsetParent !== null);
  if (!hits.length) return;
  event.preventDefault(); const index = hits.indexOf(document.activeElement as HTMLButtonElement);
  hits[index < 0 ? (event.key === 'ArrowDown' ? 0 : hits.length - 1) : Math.max(0, Math.min(hits.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))].focus();
});
host.onReady((ready) => {
  applyHostReady(ready, document.documentElement); deviceStorage = ready.features?.deviceStorage === true;
  if (sessionId !== (ready.session?.id ?? null)) { sessionId = ready.session?.id ?? null; addingToChat = false; copyMessage = ''; renderResults(); }
  const coarsePointer = ready.device?.pointer === 'coarse' || (!ready.device && window.matchMedia('(pointer: coarse)').matches);
  mobileDevice = ready.device ? ready.device.formFactor !== 'desktop' : coarsePointer;
  document.documentElement.dataset.touch = String(coarsePointer || mobileDevice);
  const unchanged = directory === ready.directory;
  changeDirectory(ready.directory);
  const fingerprint = ready.item ? JSON.stringify(ready.item) : '';
  if (fingerprint && fingerprint !== readyItemFingerprint) acceptItem(ready.item);
  readyItemFingerprint = fingerprint;
  suppressReadyItem = true;
  queueMicrotask(() => { suppressReadyItem = false; });
  if (!receivedReady && !mobileDevice) input.focus();
  receivedReady = true;
  if (unchanged && directory && deviceStorage && !storageLoaded && ready.item?.kind !== 'selection' && ready.item?.kind !== 'file') {
    const target = directory; const context = contextVersion;
    void loadStorage().then(() => {
      if (context !== contextVersion || target !== directory) return;
      const restored = saved.get(target);
      if (restored) { query = restored.query; scope = restored.scope; syncControls(); schedule(true); }
    });
  }
});
host.onDirectory(changeDirectory);
host.onSession((session) => {
  const next = session?.id ?? null;
  if (sessionId === next) return;
  sessionId = next; addingToChat = false; copyMessage = ''; renderResults();
});
host.onItem((item) => {
  if (suppressReadyItem) return;
  readyItemFingerprint = item ? JSON.stringify(item) : '';
  acceptItem(item);
});
syncControls(); renderResults();
