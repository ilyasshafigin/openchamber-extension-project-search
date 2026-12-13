import { connectHost, type GuestItem } from '@openchamber/sdk';
import { applyHostReady, GUEST_UI_LOOK_CSS, mountSearchField } from '@openchamber/sdk/ui';
import type { SearchRequest, SearchResponse, SearchHit, StatusResponse, ToolStatus, PreviewResponse, SymbolEngine, SymbolProvider } from '../shared/protocol';
import { MAX_FILE_MASK_LENGTH } from '../shared/protocol';
import { highlightPreview, type PreviewToken } from './highlight';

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
type Masks = { include: string; exclude: string };
const labels: Record<Group, string> = { files: 'Files', symbols: 'Symbols', text: 'Text' };
const saved = new Map<string, Saved>();
let directory: string | null = null;
let query = '';
let activeGroup: Group = 'files';
let symbolEngine: SymbolEngine = 'auto';
let scope: Scope = 'project';
let filter: Filter | undefined;
let matchCase = false;
let wholeWord = false;
let regex = false;
let masks: Masks = { include: '', exclude: '' };
const maskHistory = new Map<string, Masks[]>();
const maskStorageKey = 'project-search.mask-history.v1';
let maskStorageLoaded = false;
let maskStoragePromise: Promise<void> | null = null;
let maskStorageDirty = false;
let maskStorageWrites = Promise.resolve();
let deviceStorage = false;
let sessionId: string | null = null;
let status: StatusResponse | null = null;
let statusError = '';
let indexError = '';
let indexing = false;
let version = 0;
let contextVersion = 0;
let directoryVersion = 0;
let statusVersion = 0;
let previewVersion = 0;
let activeId: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let data: SearchResponse | 'loading' | null = null;
let selected: SearchHit | null = null;
let selectedHitKey: string | null = null;
let resultsScroll = { top: 0, left: 0 };
let preview: PreviewResponse | 'loading' | { error: string } | null = null;
let renderedPreview: PreviewResponse | null = null;
let previewTokens: PreviewToken[][] | null = null;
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
function sameMasks(a: Masks, b: Masks) { return a.include === b.include && a.exclude === b.exclude; }
function maskValues(history: Masks[], field: keyof Masks): string[] {
  return [...new Set(history.map((item) => item[field]).filter(Boolean))].slice(0, 10);
}
function flushMaskHistory() {
  if (!deviceStorage || !maskStorageLoaded || !maskStorageDirty) return;
  maskStorageDirty = false;
  const entries = Array.from(maskHistory, ([directory, history]) => ({ directory, history }));
  maskStorageWrites = maskStorageWrites.then(() => host.storage.set(maskStorageKey, entries, { scope: 'device' })).catch(() => {});
}
function rememberMasks(target: string, value: Masks) {
  if (!value.include && !value.exclude) return;
  const history = maskHistory.get(target) ?? [];
  const values = (field: keyof Masks) => {
    const previous = maskValues(history, field);
    return value[field] ? [value[field], ...previous.filter((item) => item !== value[field])].slice(0, 10) : previous;
  };
  const include = values('include'); const exclude = values('exclude');
  if (JSON.stringify(include) === JSON.stringify(maskValues(history, 'include')) && JSON.stringify(exclude) === JSON.stringify(maskValues(history, 'exclude'))) return;
  const next = Array.from({ length: Math.max(include.length, exclude.length) }, (_, index) => ({ include: include[index] ?? '', exclude: exclude[index] ?? '' }));
  maskHistory.delete(target);
  maskHistory.set(target, next);
  while (maskHistory.size > 20) maskHistory.delete(maskHistory.keys().next().value!);
  maskStorageDirty = true; flushMaskHistory();
  if (directory === target) renderMaskHistory();
}
function loadMaskHistory(): Promise<void> {
  if (!deviceStorage || maskStorageLoaded) return Promise.resolve();
  if (maskStoragePromise) return maskStoragePromise;
  maskStoragePromise = host.storage.get(maskStorageKey, { scope: 'device' }).then((value) => {
    if (!Array.isArray(value)) return;
    const recentDirectories = new Set(maskHistory.keys());
    for (const entry of value.slice(-20)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.directory !== 'string' || !Array.isArray(entry.history)) continue;
      const current = maskHistory.get(entry.directory) ?? [];
      for (const item of entry.history.slice(0, 10)) {
        if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.include !== 'string' || typeof item.exclude !== 'string') continue;
        const pair = { include: item.include.trim(), exclude: item.exclude.trim() };
        if ((!pair.include && !pair.exclude) || pair.include.startsWith('!') || pair.exclude.startsWith('!') || pair.include.length > MAX_FILE_MASK_LENGTH || pair.exclude.length > MAX_FILE_MASK_LENGTH || current.some((existing) => sameMasks(existing, pair))) continue;
        current.push(pair);
      }
      if (current.length) maskHistory.set(entry.directory, current.slice(0, 10));
    }
    while (maskHistory.size > 20) {
      const oldest = Array.from(maskHistory.keys()).find((key) => !recentDirectories.has(key)) ?? maskHistory.keys().next().value!;
      maskHistory.delete(oldest);
    }
  }).catch(() => {}).finally(() => {
    maskStorageLoaded = true; maskStoragePromise = null; flushMaskHistory(); renderMaskHistory();
  });
  return maskStoragePromise;
}
function invalidate() {
  version++; previewVersion++; clearTimeout(timer);
  if (activeId) void request('/cancel', { id: activeId }).catch(() => {});
  activeId = null; data = null; selected = null; selectedHitKey = null; preview = null; copyMessage = ''; addingToChat = false;
}
function schedule(immediate = false) {
  invalidate(); const valid = activeGroup !== 'text' || validateMasks(); renderResults();
  if (!valid) return;
  if (!directory || !query.trim()) return;
  const current = version;
  timer = setTimeout(() => {
    if (current !== version || !directory) return;
    const target = directory;
    const group = activeGroup;
    const id = `${Date.now().toString(36)}-${++idCounter}`;
    activeId = id; data = 'loading';
    const appliedMasks = { ...masks };
    const payload: SearchRequest = { id, directory: target, query, scope, group, ...(filter ? { filter } : {}), ...(group === 'symbols' ? { symbolEngine } : {}), ...(group === 'text' ? { textOptions: { matchCase, wholeWord, regex, ...(appliedMasks.include ? { include: appliedMasks.include } : {}), ...(appliedMasks.exclude ? { exclude: appliedMasks.exclude } : {}) } } : {}) };
    void request<SearchResponse>('/search', payload).then((result) => {
      if (current === version && target === directory) { if (group === 'text' && result.state === 'ready') rememberMasks(target, appliedMasks); data = result; renderResults(); }
    }).catch((error) => {
      if (current === version && target === directory) { data = { state: 'error', results: [], message: message(error) }; renderResults(); }
    }).finally(() => { if (activeId === id) activeId = null; });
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
  const target = directory; const targetVersion = directoryVersion; indexing = true; indexError = ''; renderResults();
  let failure = '';
  try { const result = await request<ToolStatus>('/index', { directory: target }); if (result.state === 'error') failure = result.message || 'Index update failed.'; }
  catch (error) { failure = message(error); }
  finally {
    indexing = false;
    if (target === directory && targetVersion === directoryVersion) {
      await refreshStatus();
      if (target !== directory || targetVersion !== directoryVersion) return;
      indexError = failure;
      if (activeGroup === 'symbols') schedule(true);
      else renderResults();
    } else renderResults();
  }
}
function changeDirectory(next: string | null) {
  if (next === directory) return;
  remember(); directory = next; contextVersion++; directoryVersion++; statusVersion++; invalidate(); status = null; statusError = ''; indexError = ''; filter = undefined;
  matchCase = false; wholeWord = false; regex = false; masks = { include: '', exclude: '' };
  includeInput.value = ''; excludeInput.value = ''; clearMaskError();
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
  if (item.kind === 'selection') { query = item.text; activeGroup = 'text'; regex = false; filter = undefined; persistable = false; protectedSelection = true; }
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
  if (event.key === 'Enter' && event.target === input && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault(); event.stopPropagation(); if (query.trim()) schedule(true);
  }
}, true);
const modeRow = element('div', 'mode-row'); modeRow.setAttribute('role', 'tablist'); modeRow.setAttribute('aria-label', 'Search type');
const groups: Group[] = ['files', 'symbols', 'text'];
const modeButtons = new Map<Group, HTMLButtonElement>();
function activateGroup(value: Group) {
  if (activeGroup === value) return;
  contextVersion++; activeGroup = value; syncControls(); schedule(true);
}
for (const value of groups) {
  const control = button(labels[value], () => activateGroup(value), 'mode-button');
  control.id = `tab-${value}`; control.setAttribute('role', 'tab'); control.setAttribute('aria-controls', 'search-results');
  control.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const index = groups.indexOf(value);
    const next = event.key === 'ArrowRight' ? groups[(index + 1) % groups.length]
      : event.key === 'ArrowLeft' ? groups[(index + groups.length - 1) % groups.length]
      : event.key === 'Home' ? groups[0] : event.key === 'End' ? groups[groups.length - 1] : undefined;
    if (!next) return;
    event.preventDefault(); activateGroup(next); modeButtons.get(next)?.focus();
  });
  modeButtons.set(value, control); modeRow.append(control);
}
const scopeRow = element('div', 'scope-row');
const scopeLabel = element('label', 'scope-label', 'Search in'); scopeLabel.setAttribute('for', 'scope');
const select = document.createElement('select'); select.id = 'scope'; select.setAttribute('aria-label', 'Search scope');
for (const [value, label] of [['project', 'Project'], ['all', 'All files']]) { const option = document.createElement('option'); option.value = value; option.textContent = label; select.append(option); }
const scopePicker = element('div', 'scope-picker'); scopePicker.append(scopeLabel, select); scopeRow.append(scopePicker);
const filterArea = element('div', 'filter-area');
const textControls = element('div', 'text-controls');
const toggleRow = element('div', 'text-toggle-row');
function textToggle(label: string, glyph: string, update: () => void) {
  const control = button(glyph, () => { update(); syncControls(); schedule(true); }, 'text-toggle');
  control.setAttribute('aria-label', label); control.title = label;
  toggleRow.append(control); return control;
}
const caseToggle = textToggle('Match case', 'Aa', () => { matchCase = !matchCase; });
const wordToggle = textToggle('Whole word', 'ab', () => { wholeWord = !wholeWord; });
wordToggle.classList.add('whole-word');
const regexToggle = textToggle('Use regular expression', '.*', () => { regex = !regex; });
scopeRow.prepend(toggleRow);
const maskBody = element('div', 'mask-body');
const maskHelp = element('p', 'mask-help', 'One glob per field. Brace patterns such as *.{kt,kts} are supported.');
function maskInput(label: string, placeholder: string, field: keyof Masks) {
  const wrapper = element('div', 'mask-field');
  const caption = document.createElement('label'); caption.textContent = label; caption.htmlFor = `mask-${field}`;
  const row = element('div', 'mask-input-row');
  const control = document.createElement('input'); control.type = 'text'; control.placeholder = placeholder; control.maxLength = MAX_FILE_MASK_LENGTH; control.autocomplete = 'off';
  control.id = `mask-${field}`;
  const history = document.createElement('select'); history.className = 'mask-history-select';
  history.setAttribute('aria-label', `${label} mask history`); history.title = `${label} mask history`;
  history.addEventListener('change', () => { if (history.value) { control.value = history.value; schedule(true); } history.value = ''; });
  const clear = button('×', () => { control.value = ''; schedule(true); control.focus(); }, 'mask-clear');
  clear.setAttribute('aria-label', `Clear ${label.toLowerCase()} mask`); clear.title = `Clear ${label.toLowerCase()} mask`;
  control.addEventListener('input', () => schedule());
  control.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); schedule(true); }
  });
  row.append(control, history, clear); wrapper.append(caption, row); maskBody.append(wrapper);
  return { control, history };
}
maskBody.append(maskHelp);
const includeField = maskInput('Include', '*.kt', 'include');
const excludeField = maskInput('Exclude', '**/generated/**', 'exclude');
const includeInput = includeField.control; const excludeInput = excludeField.control;
const maskError = element('p', 'mask-error');
maskError.id = 'mask-error'; maskError.setAttribute('role', 'alert');
includeInput.setAttribute('aria-describedby', maskError.id); excludeInput.setAttribute('aria-describedby', maskError.id);
function clearMaskError() {
  maskError.textContent = ''; includeInput.removeAttribute('aria-invalid'); excludeInput.removeAttribute('aria-invalid');
}
maskBody.append(maskError);
function validateMasks(): boolean {
  const next = { include: includeInput.value.trim(), exclude: excludeInput.value.trim() };
  clearMaskError();
  const invalid = next.include.startsWith('!') || next.include.length > MAX_FILE_MASK_LENGTH ? includeInput : next.exclude.startsWith('!') || next.exclude.length > MAX_FILE_MASK_LENGTH ? excludeInput : null;
  if (invalid) {
    maskError.textContent = invalid.value.trim().startsWith('!') ? 'Do not start a mask with !. Use Exclude for patterns to omit.' : `Masks must be at most ${MAX_FILE_MASK_LENGTH} characters.`;
    invalid.setAttribute('aria-invalid', 'true'); return false;
  }
  masks = next;
  return true;
}
textControls.append(maskBody);
form.append(searchWrap, modeRow, scopeRow, textControls, filterArea);
const content = element('div', 'content');
content.id = 'search-results'; content.setAttribute('role', 'tabpanel');
panel.append(form, content); app.append(panel);
function syncControls() {
  syncSearchField(); select.value = scope; filterArea.replaceChildren();
  textControls.hidden = activeGroup !== 'text'; toggleRow.hidden = activeGroup !== 'text';
  caseToggle.setAttribute('aria-pressed', String(matchCase)); wordToggle.setAttribute('aria-pressed', String(wholeWord)); regexToggle.setAttribute('aria-pressed', String(regex));
  renderMaskHistory();
  for (const [value, control] of modeButtons) {
    control.setAttribute('aria-selected', String(activeGroup === value)); control.tabIndex = activeGroup === value ? 0 : -1;
  }
  content.setAttribute('aria-labelledby', `tab-${activeGroup}`);
  if (filter) {
    const label = element('span', 'filter-label', `${filter.kind === 'file' ? 'File' : 'Folder'}: ${filter.path}`);
    const clear = button('Clear', () => { contextVersion++; filter = undefined; syncControls(); schedule(true); focusInputOnDesktop(); });
    clear.setAttribute('aria-label', 'Clear file or folder filter'); filterArea.append(label, clear);
  }
}
function renderMaskHistory() {
  const history = directory ? maskHistory.get(directory) ?? [] : [];
  for (const [field, picker] of [['include', includeField.history], ['exclude', excludeField.history]] as const) {
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = 'History';
    picker.replaceChildren(placeholder);
    for (const value of maskValues(history, field)) {
      const option = document.createElement('option'); option.value = value; option.textContent = value; picker.append(option);
    }
    picker.disabled = picker.options.length === 1;
  }
}
function syncSearchField() {
  searchField.update({ value: query, placeholder: `Search ${labels[activeGroup].toLowerCase()}` });
}
select.addEventListener('change', () => { contextVersion++; scope = select.value === 'all' ? 'all' : 'project'; remember(); schedule(true); });
function hitButton(group: Group, hit: SearchHit, detail?: string): HTMLButtonElement {
  const key = JSON.stringify([group, hit.path, hit.line ?? null, hit.column ?? null, hit.name ?? null, hit.kind ?? null, hit.snippet ?? null]);
  const btn = button('', () => void openPreview(hit, key), 'hit');
  btn.dataset.hitKey = key;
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
  if (selectedHitKey === key) btn.classList.add('selected');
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
    wrap.append(element('div', 'tool-message', tool.message || 'Search is unavailable.'));
    wrap.append(button('Retry', () => { void refreshStatus(); schedule(true); }));
  }
  return wrap;
}
function section(group: Group): HTMLElement {
  const section = element('section', 'group'); const head = element('div', 'group-head');
  const heading = element('h2', 'sr-only', labels[group]); head.append(heading);
  const result = data;
  const resolved = result && result !== 'loading' ? result : undefined;
  const provider = group === 'symbols' ? symbolProvider(resolved) : undefined;
  if (result && result !== 'loading' && result.state === 'ready') head.append(element('span', 'count', `${result.results.length}${result.truncated ? '+' : ''} ${result.results.length === 1 && !result.truncated ? 'result' : 'results'}`));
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
  if (group === 'text' && (includeInput.hasAttribute('aria-invalid') || excludeInput.hasAttribute('aria-invalid'))) { section.append(element('p', 'empty', 'Fix the file mask to search.')); return section; }
  if (!result || result === 'loading') { section.append(element('p', 'empty', 'Searching…')); return section; }
  if (result.state !== 'ready') { section.append(element('p', 'empty', result.message || 'Search is unavailable.')); return section; }
  if (!result.results.length) { section.append(element('p', 'empty', result.truncated ? 'No matches in the limited results.' : 'No matches.')); return section; }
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
async function openPreview(hit: SearchHit, key: string) {
  if (!directory) return;
  const scroller = document.scrollingElement;
  resultsScroll = { top: scroller?.scrollTop ?? 0, left: scroller?.scrollLeft ?? 0 };
  selectedHitKey = key;
  const target = directory; const requestVersion = version; const seq = ++previewVersion;
  selected = hit; preview = 'loading'; previewTokens = null; copyMessage = ''; addingToChat = false; renderResults();
  content.querySelector<HTMLElement>('.preview-title')?.focus({ preventScroll: true });
  try {
    const result = await request<PreviewResponse>('/preview', { directory: target, path: hit.path, ...(hit.line ? { line: hit.line } : {}) });
    if (seq === previewVersion && requestVersion === version && target === directory) {
      const tokens = await highlightPreview(hit.path, result.lines);
      if (seq === previewVersion && requestVersion === version && target === directory) {
        preview = result;
        previewTokens = tokens;
      }
    }
  }
  catch (error) { if (seq === previewVersion && requestVersion === version && target === directory) preview = { error: message(error) }; }
  if (seq === previewVersion && requestVersion === version && target === directory) renderResults();
}
function closePreview() {
  if (!selected) return;
  const key = selectedHitKey;
  previewVersion++; selected = null; preview = null; previewTokens = null; copyMessage = ''; addingToChat = false; renderResults();
  const scroller = document.scrollingElement;
  if (scroller) { scroller.scrollTop = resultsScroll.top; scroller.scrollLeft = resultsScroll.left; }
  const hit = Array.from(content.querySelectorAll<HTMLButtonElement>('.hit')).find((item) => item.dataset.hitKey === key);
  if (hit && hit.offsetParent !== null) hit.focus({ preventScroll: true });
  else focusInputOnDesktop();
}
function previewPanel(existingCode: HTMLElement | null): HTMLElement {
  const box = element('section', 'preview');
  box.setAttribute('aria-label', 'Preview');
  const head = element('div', 'preview-head');
  const close = button('←', closePreview, 'preview-back');
  close.setAttribute('aria-label', 'Back to results');
  close.dataset.previewControl = 'close'; head.append(close);
  const title = element('h2', 'preview-title preview-path', selected ? `${selected.path}${selected.line ? `:${selected.line}` : ''}` : ''); title.tabIndex = -1; head.append(title);
  box.append(head); if (!selected) return box;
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
    if (loaded.truncated) box.append(element('p', 'preview-note', 'Showing a fragment of this file.'));
    const code = existingCode ?? element('div', 'code');
    if (!existingCode) {
      code.setAttribute('aria-label', 'Read-only file preview');
      code.tabIndex = 0;
      loaded.lines.forEach((line, index) => {
        const number = loaded.startLine + index;
        const row = element('div', `code-line${number === selected?.line ? ' current' : ''}`);
        const text = element('span', 'line-content');
        const tokens = previewTokens?.[index];
        if (tokens?.length) for (const token of tokens) {
          const span = element('span', '', token.content); if (token.color) span.style.color = token.color; text.append(span);
        }
        else text.textContent = line || ' ';
        row.append(element('span', 'line-number', String(number)), text); code.append(row);
      });
    }
    box.append(code);
  }
  return box;
}
function renderResults() {
  const active = document.activeElement as HTMLElement | null;
  const focusKey = active?.classList.contains('hit') ? active.dataset.hitKey : undefined;
  const previewFocused = active?.classList.contains('preview-title');
  const codeFocused = active?.classList.contains('code');
  const previewControl = active?.dataset.previewControl;
  const engineFocused = active?.id === 'symbol-engine';
  const loaded = preview && preview !== 'loading' && !('error' in preview) ? preview : null;
  const existingCode = loaded && loaded === renderedPreview ? content.querySelector<HTMLElement>('.code') : null;
  const codeScroll = existingCode ? { top: existingCode.scrollTop, left: existingCode.scrollLeft } : null;
  panel.classList.toggle('showing-preview', !!selected);
  form.hidden = !!selected;
  if (selected) { content.removeAttribute('role'); content.removeAttribute('aria-labelledby'); }
  else { content.setAttribute('role', 'tabpanel'); content.setAttribute('aria-labelledby', `tab-${activeGroup}`); }
  content.replaceChildren();
  if (!directory) { content.append(element('p', 'empty', 'Select a worktree to search.')); return; }
  if (selected) content.append(previewPanel(existingCode));
  else {
    if (statusError) { const error = element('div', 'notice status-error', `Tool operation failed: ${statusError}`); error.append(button('Retry', () => { void refreshStatus(); schedule(true); })); content.append(error); }
    if (activeGroup === 'symbols' && indexError) { const error = element('div', 'notice status-error', indexError === 'Index update failed.' ? indexError : `Index update failed: ${indexError}`); error.append(button('Retry', () => void updateIndex())); content.append(error); }
    const list = element('div', 'results');
    list.append(section(activeGroup)); content.append(list);
  }
  if (existingCode && codeScroll) {
    existingCode.scrollTop = codeScroll.top; existingCode.scrollLeft = codeScroll.left;
  } else if (loaded && selected?.line) {
    const code = content.querySelector<HTMLElement>('.code');
    const row = code?.querySelector<HTMLElement>('.code-line.current');
    if (code && row) code.scrollTop += row.getBoundingClientRect().top - code.getBoundingClientRect().top - code.clientHeight / 2 + row.clientHeight / 2;
  }
  renderedPreview = loaded;
  if (focusKey) Array.from(content.querySelectorAll<HTMLButtonElement>('.hit')).find((hit) => hit.dataset.hitKey === focusKey)?.focus({ preventScroll: true });
  else if (previewFocused) content.querySelector<HTMLElement>('.preview-title')?.focus({ preventScroll: true });
  else if (codeFocused) content.querySelector<HTMLElement>('.code')?.focus({ preventScroll: true });
  else if (previewControl) Array.from(content.querySelectorAll<HTMLButtonElement>('[data-preview-control]')).find((control) => control.dataset.previewControl === previewControl)?.focus({ preventScroll: true });
  else if (engineFocused) content.querySelector<HTMLSelectElement>('#symbol-engine')?.focus({ preventScroll: true });
}
app.addEventListener('keydown', (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (selected) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePreview(); }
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
  void loadMaskHistory();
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
