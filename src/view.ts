import { DELETION_RECOVERY_DAYS, saveAutoReveal } from './config';
import { parseCredentials, validateCredentials } from './credentials';
import { renderJson } from './json-view';
import { bindRegionPicker } from './region-picker';
import { friendlyError, isListComplete, type Session, type SessionState } from './session';
import { buildSecretTree, type SecretFolder } from './secret-tree';
import type { SecretSummary, SecretValue, SecretWriteValue } from './types';

const icons = {
  lock: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12h14m-5-5 5 5-5 5"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5 12 4 4 10-10"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg>',
  expand: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5"/></svg>',
  sort: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M7 20V4m-4 4 4-4 4 4m6-4v16m-4-4 4 4 4-4"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 6h5m4 0h7M4 12h10m4 0h2M4 18h2m4 0h10"/><circle cx="11" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="18" r="2"/></svg>',
};
const dateTimeFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const listDateOptions = { day: '2-digit', month: 'short', year: 'numeric' } as const;
const listDateFormat = new Intl.DateTimeFormat('en-GB', listDateOptions);
const listAccessDateFormat = new Intl.DateTimeFormat('en-GB', { ...listDateOptions, timeZone: 'UTC' });
const accessDateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const relativeDays = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const shortDateFormat = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short' });
const largeEditorValueLength = 8_192;
const columns = [
  ['name', 'Secret name'], ['createdAt', 'Created'], ['changedAt', 'Last changed'], ['accessedAt', 'Last accessed'],
] as const;
type SortKey = typeof columns[number][0];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name: keyof typeof icons, className = ''): HTMLElement {
  const node = el('span', `icon ${className}`);
  // Only fixed, application-owned SVG markup is inserted as HTML.
  node.innerHTML = icons[name];
  return node;
}

function button(text: string, className = 'button secondary', name?: keyof typeof icons): HTMLButtonElement {
  const node = el('button', className);
  node.type = 'button';
  if (name) node.append(icon(name));
  node.append(document.createTextNode(text));
  return node;
}

function loadingIndicator(message: string, className = ''): HTMLElement {
  const node = el('span', `loading-status ${className}`);
  node.setAttribute('role', 'status');
  node.setAttribute('aria-live', 'polite');
  const spinner = el('span', 'spinner');
  spinner.setAttribute('aria-hidden', 'true');
  node.append(spinner, el('span', '', message));
  return node;
}

function errorNotice(message: string): HTMLElement {
  const notice = el('div', 'notice error', message);
  notice.setAttribute('role', 'alert');
  return notice;
}

function date(value?: Date, format = dateTimeFormat): string {
  if (!value || !Number.isFinite(value.getTime())) return '—';
  return format.format(value);
}

function lastAccessed(value?: Date): string {
  return value ? date(value, accessDateFormat) : 'Never';
}

function listDate(value?: Date, format = listDateFormat): HTMLElement | string {
  const text = date(value, format);
  // British English abbreviates September to four letters. Keep all months three letters wide.
  return text === '—' ? text : el('span', 'list-date', text.replace('Sept', 'Sep'));
}

function compareSecrets(a: SecretSummary, b: SecretSummary, key: SortKey, ascending: boolean): number {
  const direction = ascending ? 1 : -1;
  if (key === 'name') return direction * a.name.localeCompare(b.name);
  const left = a[key]?.getTime() ?? NaN;
  const right = b[key]?.getTime() ?? NaN;
  // Keep missing dates last in both directions. Equal dates retain the session's name order.
  if (!Number.isFinite(left)) return Number.isFinite(right) ? 1 : 0;
  if (!Number.isFinite(right)) return -1;
  return direction * (left - right);
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function isStructuredJson(text: string): boolean {
  return /^\s*[\[{]/.test(text) && isJson(text);
}

type FolderAction = 'renameFolder' | 'cloneFolder' | 'deleteFolder';
type ValueEditor = {
  action: 'edit';
  arn: string;
  requestToken?: string;
  originalValue?: SecretWriteValue;
  valueRequest?: AbortController;
  valueFrame?: number;
  valueError?: string;
};
type Editor = { region: string } & (
  | { action: 'create' | 'renameSecret' | 'delete'; arn?: string; requestToken?: string }
  | ValueEditor
  | { action: FolderAction; prefix: string; expectedArns: string[] }
);

export function createApp(root: HTMLElement, session: Session): () => void {
  let pasteMode = false;
  let search = '';
  let listView = false;
  let sortKey: SortKey = 'accessedAt';
  let ascending = true;
  const expandedFolders = new Set<string>();
  let displayedContext = '';
  let editor: Editor | undefined;
  let viewedValue: SecretValue | undefined;
  let showFormattedJson = false;
  const useFolderPopover = typeof HTMLElement.prototype.showPopover === 'function' && CSS.supports('position-area', 'block-end span-inline-start');
  root.innerHTML = `
    <header class="topbar">
      <div class="topbar-content">
        <p class="brand">AWS Secrets Manager</p>
        <div class="topbar-controls">
          <div class="session-summary">
            <div id="identity" class="identity"></div>
            <p id="session-note" hidden></p>
          </div>
          <div class="region-control select-control">
            <select id="region" aria-label="AWS region"></select>
            <button type="button" id="region-trigger" popovertarget="region-picker" hidden><span class="region-label"></span></button>
            ${icons.chevron}
            <div id="region-picker" popover hidden>
              <label class="region-search">${icons.search}<input id="region-search" type="text" role="combobox" aria-label="Search AWS regions" aria-autocomplete="list" aria-controls="region-results" aria-expanded="true" placeholder="Search by code or name…" autocomplete="off" autocapitalize="off" spellcheck="false" autofocus></label>
              <ul id="region-results" role="listbox" aria-label="AWS regions"></ul>
              <p id="region-no-matches" role="status" hidden>No matching regions</p>
            </div>
          </div>
          <details id="workspace-settings" class="workspace-settings" hidden>
            <summary id="settings-trigger" class="button secondary" title="Settings">${icons.settings}<span>Settings</span></summary>
            <div class="settings-panel" tabindex="-1">
              <div class="setting">
                <label class="mode-toggle"><span>Auto-reveal values</span><input type="checkbox" role="switch" id="auto-reveal" aria-describedby="auto-reveal-hint"></label>
                <p id="auto-reveal-hint">Show values as you open secrets. This preference is saved.</p>
              </div>
              <div class="setting">
                <label class="mode-toggle"><span>Write mode</span><input type="checkbox" role="switch" id="write-mode" aria-describedby="write-mode-hint"></label>
                <p id="write-mode-hint">Allow changes until you switch regions or end the session.</p>
              </div>
            </div>
          </details>
          <button type="button" id="logout" class="button subtle">Disconnect</button>
        </div>
      </div>
    </header>
    <main id="content"></main>
    <dialog id="secret-editor" class="secret-editor" aria-labelledby="editor-title" aria-describedby="editor-description">
      <form id="editor-form" autocomplete="off">
        <h2 id="editor-title"></h2>
        <p id="editor-description"></p>
        <fieldset id="editor-fields">
          <div id="create-fields">
            <label class="field">Name<input id="secret-name-input" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="512" /></label>
            <label class="field">Description <span class="optional">optional</span><input id="secret-description-input" autocomplete="off" maxlength="2048" /></label>
          </div>
          <div id="value-fields">
            <label class="field">Format
              <span class="select-control">
                <select id="secret-format"><option value="text">Text</option><option value="json">JSON</option><option value="binary">Binary (Base64)</option></select>
                ${icons.chevron}
              </span>
            </label>
            <div class="field value-input-field">
              <div class="value-input-heading">
                <label for="secret-value-input">Value</label>
                <button type="button" id="editor-expand" class="button subtle" aria-controls="secret-value-input" aria-expanded="false">Expand</button>
              </div>
              <textarea id="secret-value-input" rows="6" aria-describedby="secret-value-syntax" autocomplete="off" autocapitalize="off" spellcheck="false" writingsuggestions="false"></textarea>
            </div>
            <p id="secret-value-syntax" class="field-hint" role="status"></p>
          </div>
          <div id="destination-fields" hidden>
            <label class="field"><span id="destination-label"></span><input id="destination-name" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="512" required disabled /></label>
          </div>
          <div id="deletion-fields" hidden>
            <label class="field">Recovery window (days)<input id="recovery-days" type="number" min="${DELETION_RECOVERY_DAYS.min}" max="${DELETION_RECOVERY_DAYS.max}" step="1" value="${DELETION_RECOVERY_DAYS.default}" aria-describedby="recovery-days-hint" required disabled /></label>
            <p id="recovery-days-hint" class="field-hint">Choose ${DELETION_RECOVERY_DAYS.min} to ${DELETION_RECOVERY_DAYS.max} days.</p>
          </div>
        </fieldset>
        <div id="editor-feedback"></div>
        <div class="editor-actions">
          <button type="button" id="editor-cancel" class="button secondary">Cancel</button>
          <button type="submit" id="editor-submit" class="button primary"></button>
        </div>
      </form>
    </dialog>
    <dialog id="secret-viewer" class="secret-viewer" aria-labelledby="viewer-title">
      <header class="viewer-heading">
        <h2 id="viewer-title"></h2>
        <button type="button" id="viewer-close" class="icon-button" aria-label="Close expanded value">${icons.close}</button>
      </header>
      <div class="viewer-actions"></div>
      <div class="value-display"></div>
      <p class="viewer-feedback copy-status sr-only" role="status"></p>
    </dialog>`;
  const query = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const content = query<HTMLElement>('#content');
  const sessionNote = query('#session-note');
  const updateRegion = bindRegionPicker(query('.region-control'), session);
  query('#logout').addEventListener('click', () => session.disconnect());
  const settings = query<HTMLDetailsElement>('#workspace-settings');
  const settingsTrigger = query('#settings-trigger');
  const autoReveal = query<HTMLInputElement>('#auto-reveal');
  const writeMode = query<HTMLInputElement>('#write-mode');
  autoReveal.addEventListener('change', () => {
    saveAutoReveal(autoReveal.checked);
    void session.setAutoReveal(autoReveal.checked);
  });
  writeMode.addEventListener('change', () => session.setWriteEnabled(writeMode.checked));
  settings.addEventListener('focusout', (event) => {
    if (event.relatedTarget instanceof Node && !settings.contains(event.relatedTarget)) settings.open = false;
  });
  const dismissSettings = (event: MouseEvent) => {
    if (settings.open && event.target instanceof Node && !settings.contains(event.target)) settings.open = false;
  };
  document.addEventListener('click', dismissSettings);

  const dialog = query<HTMLDialogElement>('#secret-editor');
  const viewer = query<HTMLDialogElement>('#secret-viewer');
  const viewerTitle = query('#viewer-title');
  const viewerActions = query('#secret-viewer .viewer-actions');
  const viewerDisplay = query('#secret-viewer .value-display');
  const viewerFeedback = query('#secret-viewer .viewer-feedback');
  const viewerClose = query<HTMLButtonElement>('#viewer-close');

  function closeViewer(restoreFocus = false): void {
    if (!viewedValue) return;
    viewedValue = undefined;
    viewerTitle.textContent = '';
    viewerActions.replaceChildren();
    viewerDisplay.replaceChildren();
    viewerFeedback.textContent = '';
    viewerFeedback.classList.add('sr-only');
    viewer.close();
    if (restoreFocus) content.querySelector<HTMLButtonElement>('#expand-value')?.focus({ preventScroll: true });
  }

  viewerClose.addEventListener('click', () => closeViewer(true));
  viewer.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeViewer(true);
  });

  function jsonViewToggle(id: string, value: SecretValue): HTMLButtonElement {
    const label = () => showFormattedJson ? 'Show raw JSON' : 'Show formatted JSON';
    const control = button(label());
    control.id = id;
    control.classList.add('json-view-toggle');
    control.addEventListener('click', () => {
      if (!control.isConnected || session.state.selected?.value !== value) return;
      showFormattedJson = !showFormattedJson;
      for (const scope of [content, viewer]) {
        const toggle = scope.querySelector('.json-view-toggle');
        const pre = scope.querySelector<HTMLElement>('.secret-value');
        if (!toggle || !pre) continue;
        renderJson(pre, value.text, showFormattedJson);
        toggle.textContent = label();
      }
    });
    return control;
  }

  const editorForm = query<HTMLFormElement>('#editor-form');
  const nameInput = query<HTMLInputElement>('#secret-name-input');
  const descriptionInput = query<HTMLInputElement>('#secret-description-input');
  const formatInput = query<HTMLSelectElement>('#secret-format');
  const valueInput = query<HTMLTextAreaElement>('#secret-value-input');
  const expandEditor = query<HTMLButtonElement>('#editor-expand');
  const valueSyntax = query('#secret-value-syntax');
  const destinationInput = query<HTMLInputElement>('#destination-name');
  const recoveryDaysInput = query<HTMLInputElement>('#recovery-days');
  const cancel = query<HTMLButtonElement>('#editor-cancel');
  const submit = query<HTMLButtonElement>('#editor-submit');
  const editorActions = {
    create: { trigger: 'create-secret', title: 'Create secret', submit: 'Create secret', progress: 'Creating secret…' },
    edit: { trigger: 'edit-value', title: 'Edit value', submit: 'Save value', progress: 'Saving value…' },
    renameSecret: { trigger: 'rename-secret', title: 'Rename secret', submit: 'Rename secret', progress: 'Renaming secret…' },
    delete: { trigger: 'delete-secret', title: 'Schedule deletion', submit: 'Schedule deletion', progress: 'Scheduling deletion…' },
    renameFolder: { trigger: 'rename', title: 'Rename folder', submit: 'Rename secrets', progress: 'Renaming secrets…' },
    cloneFolder: { trigger: 'clone', title: 'Clone folder', submit: 'Clone secrets', progress: 'Cloning secrets…' },
    deleteFolder: { trigger: 'delete', title: 'Schedule folder deletion', submit: 'Schedule deletion', progress: 'Scheduling deletion…' },
  };

  function validateEditorValue(): void {
    const jsonDraft = formatInput.value === 'json' && valueInput.value !== '';
    const error = jsonDraft && !isJson(valueInput.value) ? 'Enter valid JSON.' : '';
    valueInput.setCustomValidity(error);
    valueInput.setAttribute('aria-invalid', String(Boolean(error)));
    const message = error || (jsonDraft ? 'Valid JSON.' : '');
    if (valueSyntax.textContent !== message) valueSyntax.textContent = message;
  }

  function renderEditorFeedback(state: SessionState): void {
    const feedback = query('#editor-feedback');
    feedback.replaceChildren();
    const loadingValue = editor?.action === 'edit' && Boolean(editor.valueRequest);
    const busy = state.mutationLoading || loadingValue;
    if (loadingValue) feedback.append(loadingIndicator('Loading current value…'));
    if (editor?.action === 'edit' && editor.valueError) feedback.append(errorNotice(editor.valueError));
    if (state.mutationError) feedback.append(errorNotice(state.mutationError));
    if (editor && state.mutationLoading) feedback.append(loadingIndicator(state.mutationProgress ?? editorActions[editor.action].progress));
    query<HTMLFieldSetElement>('#editor-fields').disabled = busy;
    cancel.disabled = state.mutationLoading;
    submit.disabled = busy;
  }

  function folderMenuButton(prefix: string): HTMLButtonElement | undefined {
    return [...content.querySelectorAll<HTMLButtonElement>('.folder-menu-trigger')].find((node) =>
      node.dataset.folderPrefix === prefix);
  }

  function setEditorExpanded(expanded: boolean): void {
    const { scrollTop, scrollLeft } = valueInput;
    dialog.classList.toggle('is-expanded', expanded);
    expandEditor.setAttribute('aria-expanded', String(expanded));
    expandEditor.textContent = expanded ? 'Collapse' : 'Expand';
    valueInput.scrollTop = scrollTop;
    valueInput.scrollLeft = scrollLeft;
  }

  function closeEditor(restoreFocus = false): void {
    const current = editor;
    if (!current) return;
    editor = undefined;
    if (current.action === 'edit') {
      current.valueRequest?.abort();
      if (current.valueFrame !== undefined) cancelAnimationFrame(current.valueFrame);
    }
    editorForm.reset();
    validateEditorValue();
    dialog.close();
    query('#editor-description').textContent = '';
    query('#editor-feedback').replaceChildren();
    setEditorExpanded(false);
    if (restoreFocus) {
      const trigger = 'prefix' in current
        ? folderMenuButton(current.prefix)
        : content.querySelector<HTMLButtonElement>(`#${editorActions[current.action].trigger}`);
      (trigger && !trigger.disabled ? trigger : settingsTrigger).focus();
    }
  }

  function setEditorValue(current: ValueEditor, value: SecretWriteValue): void {
    current.originalValue = value;
    const { kind, text } = value;
    formatInput.value = kind === 'text' && isStructuredJson(text) ? 'json' : kind;
    valueInput.value = text;
    validateEditorValue();
  }

  async function loadEditorValue(current: ValueEditor, signal: AbortSignal, revealedValue?: SecretValue): Promise<void> {
    try {
      const value = revealedValue ?? await session.readSelectedValue(signal);
      if (editor !== current) return;
      if (value) setEditorValue(current, value);
      else current.valueError = 'Could not load the current value.';
    } catch (error) {
      if (editor !== current) return;
      current.valueError = `Could not load the current value. ${friendlyError(error)}`;
    }
    current.valueRequest = undefined;
    renderEditorFeedback(session.state);
    if (document.activeElement === cancel) valueInput.focus();
  }

  function openEditor(action: Editor['action'], prefix?: string): void {
    session.checkExpiry();
    const state = session.state;
    const selected = state.selected;
    if (!state.writeEnabled || state.mutationLoading || editor) return;
    const revealedValue = selected?.value;
    const deferValue = (revealedValue?.text.length ?? 0) >= largeEditorValueLength;

    if (action === 'renameFolder' || action === 'cloneFolder' || action === 'deleteFolder') {
      if (!prefix || !isListComplete(state)) return;
      const expectedArns = state.secrets.filter((secret) => secret.name.startsWith(prefix)).map((secret) => secret.arn);
      if (!expectedArns.length) return;
      editor = { action, region: state.region, prefix, expectedArns };
    } else if (action === 'create') {
      editor = { action, region: state.region };
    } else {
      if (!selected || selected.metadataLoading || selected.metadata?.deletedAt) return;
      const target = { region: state.region, arn: selected.summary.arn };
      if (action === 'edit') {
        if (selected.valueLoading) return;
        editor = { action, ...target, valueRequest: !revealedValue || deferValue ? new AbortController() : undefined };
      } else editor = { action, ...target };
    }

    const creating = action === 'create';
    const renaming = action === 'renameFolder' || action === 'renameSecret';
    const hasDestination = renaming || action === 'cloneFolder';
    const usesRecoveryWindow = renaming || action === 'deleteFolder' || action === 'delete';
    const writesValue = creating || action === 'edit';
    const labels = editorActions[action];
    query('#editor-title').textContent = labels.title;
    const description = query('#editor-description');
    if ('prefix' in editor) {
      const count = editor.expectedArns.length;
      const scope = `${count} secret${count === 1 ? '' : 's'} listed under “${editor.prefix}”, including subfolders`;
      if (action === 'renameFolder') {
        description.textContent = `Rename ${scope}. Each copy gets a new ARN and keeps only the current version. The app schedules deletion of the originals after copying. Update consumers to use the new names or ARNs.`;
      } else if (action === 'cloneFolder') {
        description.textContent = `Copy ${scope}. Each copy gets a new ARN and keeps only the current version. The original secrets stay in place.`;
      } else {
        description.textContent = `Schedule deletion for ${scope}. Secrets become unavailable as soon as AWS schedules deletion. You can restore them in AWS during the recovery window.`;
      }
    } else if (creating) description.textContent = `Create a secret in ${state.region} (account ${state.identity?.account}).`;
    else if (action === 'renameSecret') description.textContent = `Copy the current version of “${selected!.summary.name}” to a new name and ARN, then schedule deletion of the original. Update consumers to use the new name or ARN.`;
    else if (action === 'delete') description.textContent = `“${selected!.summary.name}” will become unavailable immediately. You can restore it in AWS until the recovery window ends.`;
    else description.textContent = `Save a new current value for “${selected!.summary.name}”.`;
    if (hasDestination) {
      query('#destination-label').textContent = 'prefix' in editor ? 'New folder path' : 'New secret name';
      destinationInput.value = 'prefix' in editor ? editor.prefix : selected!.summary.name;
    }
    query('#create-fields').hidden = !creating;
    query('#value-fields').hidden = !writesValue;
    query('#destination-fields').hidden = !hasDestination;
    query('#deletion-fields').hidden = !usesRecoveryWindow;
    destinationInput.disabled = !hasDestination;
    recoveryDaysInput.disabled = !usesRecoveryWindow;
    nameInput.required = creating;
    valueInput.required = writesValue;
    submit.textContent = labels.submit;
    submit.className = usesRecoveryWindow ? 'button danger' : 'button primary';
    const current = editor;
    if (current.action === 'edit' && revealedValue && !deferValue) setEditorValue(current, revealedValue);
    session.clearMutationFeedback();
    renderEditorFeedback(session.state);
    dialog.showModal();
    if (current.action === 'edit' && current.valueRequest) {
      cancel.focus();
      const { signal } = current.valueRequest;
      if (deferValue) {
        // Give the dialog a frame to paint before laying out the large textarea.
        current.valueFrame = requestAnimationFrame(() => {
          current.valueFrame = requestAnimationFrame(() => {
            current.valueFrame = undefined;
            session.checkExpiry();
            if (editor === current) void loadEditorValue(current, signal, revealedValue);
          });
        });
      } else void loadEditorValue(current, signal);
    } else if (hasDestination) {
      destinationInput.focus();
      destinationInput.select();
    } else (creating ? nameInput : usesRecoveryWindow ? cancel : valueInput).focus();
  }

  const cancelEditor = () => {
    if (session.state.mutationLoading) return;
    session.clearMutationFeedback();
    closeEditor(true);
  };
  cancel.addEventListener('click', cancelEditor);
  expandEditor.addEventListener('click', () => setEditorExpanded(!dialog.classList.contains('is-expanded')));
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (session.state.mutationLoading) return;
    if (dialog.classList.contains('is-expanded')) setEditorExpanded(false);
    else cancelEditor();
  });
  valueInput.addEventListener('input', validateEditorValue);
  formatInput.addEventListener('change', validateEditorValue);
  editorForm.addEventListener('input', () => { if (editor && !('prefix' in editor)) editor.requestToken = undefined; });
  editorForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const current = editor;
    if (!current || session.state.mutationLoading || (current.action === 'edit' && current.valueRequest)) return;
    validateEditorValue();
    if (!editorForm.reportValidity()) return;
    let saved: boolean;
    const days = recoveryDaysInput.valueAsNumber;
    if ('prefix' in current) {
      const { prefix, expectedArns, action } = current;
      if (action === 'renameFolder') saved = await session.renameFolder(prefix, destinationInput.value, days, expectedArns);
      else if (action === 'cloneFolder') saved = await session.cloneFolder(prefix, destinationInput.value, expectedArns);
      else saved = await session.deleteFolder(prefix, days, expectedArns);
    } else if (current.action === 'renameSecret') {
      saved = await session.renameSecret(destinationInput.value, days);
    } else if (current.action === 'delete') {
      saved = await session.deleteSecret(days);
    } else {
      const value: SecretWriteValue = { kind: formatInput.value === 'binary' ? 'binary' : 'text', text: valueInput.value };
      const original = current.action === 'edit' ? current.originalValue : undefined;
      // A textarea normalizes line endings. Preserve the original bytes if the draft is unchanged.
      if (original?.kind === value.kind && original.text.replace(/\r\n?/g, '\n') === value.text) value.text = original.text;
      const token = current.requestToken ??= crypto.randomUUID();
      saved = current.action === 'create'
        ? await session.createSecret({ name: nameInput.value, description: descriptionInput.value, value }, token)
        : await session.updateSecret(value, token);
    }
    if (saved && editor === current) closeEditor(true);
  });
  function clearDialogsWhenHidden(): void {
    if (!document.hidden) return;
    closeViewer();
    if (editor && editor.action !== 'create' && editor.action !== 'edit') closeEditor();
  }
  document.addEventListener('visibilitychange', clearDialogsWhenHidden);

  function renderLogin(state: SessionState): void {
    const busy = state.status === 'connecting';
    content.innerHTML = `
      <section class="login-page">
        <div class="login-card">
          <h1>Connect to AWS</h1>
          <div class="input-tabs" role="tablist" aria-label="Credential input method">
            <button type="button" id="manual-tab" role="tab" aria-selected="true" aria-controls="manual-fields">Separate fields</button>
            <button type="button" id="paste-tab" role="tab" aria-selected="false" aria-controls="paste-fields">Paste credentials</button>
          </div>
          <form id="connect-form" autocomplete="off">
            <div id="manual-fields" role="tabpanel" aria-labelledby="manual-tab">
              <label class="field">Access key ID<input id="access-key" type="password" autocomplete="new-password" spellcheck="false" required maxlength="128" /></label>
              <label class="field">Secret access key<input id="secret-key" type="password" autocomplete="new-password" spellcheck="false" required maxlength="128" /></label>
              <label class="field">Session token <span class="optional">For temporary credentials</span><textarea id="session-token" autocomplete="off" autocapitalize="off" spellcheck="false" writingsuggestions="false" maxlength="20000" rows="2"></textarea></label>
            </div>
            <div id="paste-fields" hidden role="tabpanel" aria-labelledby="paste-tab">
              <label class="field">Environment variables, AWS profile or JSON<textarea id="credentials-block" autocomplete="off" autocapitalize="off" spellcheck="false" writingsuggestions="false" rows="6" maxlength="20000" placeholder="AWS_ACCESS_KEY_ID=…&#10;AWS_SECRET_ACCESS_KEY=…"></textarea></label>
              <p class="field-hint">
                Export credentials with the AWS CLI
                <span class="command-line">
                  <code id="export-command">aws configure export-credentials --format env</code>
                  <button type="button" id="copy-command" class="button secondary" aria-label="Copy AWS CLI command">Copy</button>
                </span>
                <span id="copy-command-status" role="status"></span>
              </p>
            </div>
            <label class="field expiration-field">Expiration <span class="optional">Optional, local time</span><input id="expiration" type="datetime-local" /></label>
            <div id="login-error" class="notice error" role="alert" hidden></div>
            <button class="button primary connect-button" type="submit">Connect</button>
            <p class="privacy-note">${icons.lock}Credentials stay in this tab’s memory.</p>
          </form>
          <details class="login-guide">
            <summary>${icons.chevron}Where do I find my credentials?</summary>
            <p>For an IAM user, use an access key from <strong>Security credentials</strong>. Leave the session token blank.</p>
            <p>For AWS SSO, open <strong>Access keys</strong> for your account and role in the AWS access portal. Include the session token for temporary credentials.</p>
          </details>
        </div>
      </section>`;
    const form = content.querySelector<HTMLFormElement>('#connect-form')!;
    form.setAttribute('aria-busy', String(busy));
    const manual = content.querySelector<HTMLElement>('#manual-fields')!;
    const paste = content.querySelector<HTMLElement>('#paste-fields')!;
    const exportCommand = paste.querySelector<HTMLElement>('#export-command')!;
    const copyCommandStatus = paste.querySelector<HTMLElement>('#copy-command-status')!;
    paste.querySelector<HTMLButtonElement>('#copy-command')!.addEventListener('click', async () => {
      copyCommandStatus.textContent = '';
      try {
        await navigator.clipboard.writeText(exportCommand.textContent);
        copyCommandStatus.textContent = 'Copied.';
      } catch {
        copyCommandStatus.textContent = 'Could not copy. Select the command to copy it manually.';
      }
    });
    const errorBox = content.querySelector<HTMLElement>('#login-error')!;
    const manualTab = content.querySelector<HTMLButtonElement>('#manual-tab')!;
    const pasteTab = content.querySelector<HTMLButtonElement>('#paste-tab')!;
    const field = (id: string) => form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`)!;
    const showMethod = () => {
      manual.hidden = pasteMode;
      paste.hidden = !pasteMode;
      for (const id of ['access-key', 'secret-key']) field(id).required = !pasteMode;
      field('credentials-block').required = pasteMode;
      manualTab.setAttribute('aria-selected', String(!pasteMode));
      pasteTab.setAttribute('aria-selected', String(pasteMode));
    };
    const setMode = (value: boolean) => {
      if (pasteMode === value) return;
      pasteMode = value;
      form.reset();
      showMethod();
      errorBox.hidden = true;
      field(value ? 'credentials-block' : 'access-key').focus();
    };
    showMethod();
    manualTab.addEventListener('click', () => setMode(false));
    pasteTab.addEventListener('click', () => setMode(true));
    if (state.notice) { errorBox.textContent = state.notice; errorBox.hidden = false; }
    if (busy) {
      for (const input of content.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>('input, textarea, button')) input.disabled = true;
      form.querySelector('.connect-button')!.replaceChildren(loadingIndicator('Checking your AWS connection…', 'connection-loading'));
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy) return;
      let credentials;
      try {
        credentials = pasteMode ? parseCredentials(field('credentials-block').value) : validateCredentials({
          accessKeyId: field('access-key').value,
          secretAccessKey: field('secret-key').value,
          sessionToken: field('session-token').value,
        });
        if (field('expiration').value) credentials = validateCredentials({ ...credentials, expiration: new Date(field('expiration').value) });
      } catch (error) {
        errorBox.textContent = error instanceof Error ? error.message : 'Check your credentials.';
        errorBox.hidden = false;
        return;
      }
      form.reset();
      try { await session.connect(credentials); }
      catch (error) { session.disconnect(friendlyError(error)); }
    });
  }

  function renderDetails(state: SessionState, target: HTMLElement): void {
    const selected = state.selected;
    target.replaceChildren();
    target.setAttribute('aria-busy', String(Boolean(selected?.metadataLoading)));
    target.hidden = !selected;
    if (!selected) return;
    const copyStatus = el('p', 'copy-status sr-only');
    copyStatus.setAttribute('role', 'status');
    let copyAttempt = 0;
    let resetCopyFeedback: (() => void) | undefined;
    const copyButton = (field: 'name' | 'ARN' | 'value', readText: () => string | undefined, expanded = false) => {
      const label = `Copy secret ${field}`;
      const control = expanded ? button(label, 'button secondary', 'copy') : button('', 'icon-button copy-button', 'copy');
      const status = expanded ? viewerFeedback : copyStatus;
      const restoreLabel = () => control.replaceChildren(icon('copy'), ...(expanded ? [label] : []));
      control.id = expanded ? 'viewer-copy-value' : `copy-secret-${field.toLowerCase()}`;
      control.title = label;
      control.setAttribute('aria-label', label);
      control.addEventListener('click', async () => {
        if (!control.isConnected) return;
        const text = readText();
        if (text === undefined) return;
        const attempt = ++copyAttempt;
        resetCopyFeedback?.();
        status.classList.add('sr-only');
        status.textContent = '';
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          if (!control.isConnected || attempt !== copyAttempt) return;
          status.classList.remove('sr-only');
          status.textContent = `Could not copy secret ${field}.`;
          return;
        }
        if (!control.isConnected || attempt !== copyAttempt) return;
        control.replaceChildren(icon('check'), ...(expanded ? ['Copied'] : []));
        status.textContent = `Secret ${field} copied.`;
        const timer = window.setTimeout(restoreLabel, 2000);
        resetCopyFeedback = () => { window.clearTimeout(timer); restoreLabel(); };
      });
      return control;
    };

    const header = el('div', 'details-top');
    const name = el('div', 'secret-heading');
    const fullName = selected.summary.name;
    const title = el('h2', 'secret-title');
    title.title = fullName;
    const split = fullName.endsWith('/') ? 0 : fullName.lastIndexOf('/') + 1;
    if (split) title.append(el('span', 'secret-path', fullName.slice(0, split)));
    title.append(el('span', 'secret-basename', fullName.slice(split)));
    name.append(copyButton('name', () => fullName), title);
    const close = button('', 'icon-button', 'close');
    close.id = 'close-secret';
    close.setAttribute('aria-label', 'Close secret');
    close.addEventListener('click', () => session.closeSecret());
    header.append(name, close);
    target.append(header);

    const metadata = selected.metadata;
    const list = el('dl', 'metadata');
    const row = (label: string, value: string | HTMLElement) => {
      const wrap = el('div', 'metadata-row');
      const field = el('dd');
      field.append(value);
      wrap.append(el('dt', '', label), field);
      return wrap;
    };
    const arn = el('div', 'metadata-row metadata-arn');
    const arnValue = el('dd', 'mono');
    const arnText = el('span', 'arn-text', selected.summary.arn);
    arnText.title = selected.summary.arn;
    arnValue.append(copyButton('ARN', () => selected.summary.arn), arnText);
    arn.append(el('dt', '', 'ARN'), arnValue);
    const key = metadata?.kmsKeyId;
    const kms = el('span', key ? 'kms-key mono' : '', metadata ? key || 'AWS managed key' : '—');
    if (key) kms.title = key;
    list.append(
      arn,
      row('Created', date(metadata?.createdAt ?? selected.summary.createdAt)),
      row('Changed', date(metadata?.changedAt ?? selected.summary.changedAt)),
      row('Last accessed', lastAccessed(metadata?.accessedAt ?? selected.summary.accessedAt)),
      row('KMS key', selected.metadataLoading ? loadingIndicator('Loading metadata…') : kms),
      row('Rotation', metadata ? (metadata.rotationEnabled ? 'Enabled' : 'Disabled') : '—'),
    );
    target.append(list, copyStatus);
    const notes = el('div', 'secret-notes');
    const description = metadata?.description || selected.summary.description;
    if (description) notes.append(el('p', 'secret-description', description));
    if (metadata?.tags.length) {
      const tags = el('div', 'tags');
      for (const tag of metadata.tags) tags.append(el('span', 'tag', `${tag.key}: ${tag.value}`));
      notes.append(tags);
    }
    if (notes.childElementCount) target.append(notes);
    if (selected.metadataError) target.append(errorNotice(selected.metadataError));
    if (metadata?.deletedAt) {
      target.append(errorNotice('This secret is scheduled for deletion. You can restore it in the AWS console during the recovery window.'));
      return;
    }

    const valueSection = el('section', 'value-section');
    valueSection.setAttribute('aria-busy', String(selected.valueLoading));
    valueSection.setAttribute('aria-label', 'Current value');
    const valueActions = el('div', 'value-toolbar');
    const value = selected.value;
    const visibility = value
      ? button('Hide value', 'button secondary', 'eye')
      : selected.valueLoading ? button('Cancel') : button('Reveal value', 'button primary', 'eye');
    visibility.id = 'value-visibility';
    if (value || selected.valueLoading) visibility.addEventListener('click', () => session.hideValue());
    else visibility.addEventListener('click', () => void session.revealValue());

    const expandSlot = el('div', 'value-expand-slot');
    const formatSlot = el('div', 'value-format-slot');
    valueActions.append(visibility, expandSlot, formatSlot);
    valueSection.append(valueActions);
    if (value) {
      const { kind, text } = value;
      const canFormatJson = kind === 'text' && isStructuredJson(text);
      const expand = button('Expand', 'button secondary', 'expand');
      expand.id = 'expand-value';
      expand.setAttribute('aria-haspopup', 'dialog');
      expand.setAttribute('aria-controls', viewer.id);
      expandSlot.append(expand);
      const pre = el('pre', 'secret-value');
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', kind === 'binary' ? 'Secret value in Base64' : 'Secret value');
      const display = el('div', 'value-display');
      const readValue = () => session.state.selected?.value?.text;
      display.append(copyButton('value', readValue), pre);
      valueSection.append(display);
      if (canFormatJson) {
        renderJson(pre, text, showFormattedJson);
        formatSlot.append(jsonViewToggle('toggle-json-view', value));
      } else pre.textContent = text;
      expand.addEventListener('click', () => {
        session.checkExpiry();
        if (!expand.isConnected || document.hidden || viewer.open || editor || session.state.selected?.value !== value) return;
        const expandedPre = pre.cloneNode(true) as HTMLPreElement;
        const hideExpanded = button('Hide value', 'button secondary', 'eye');
        hideExpanded.id = 'viewer-hide-value';
        hideExpanded.addEventListener('click', () => {
          session.hideValue();
          content.querySelector<HTMLButtonElement>('#value-visibility')?.focus({ preventScroll: true });
        });
        viewedValue = value;
        viewerTitle.textContent = selected.summary.name;
        viewerActions.append(copyButton('value', readValue, true), hideExpanded);
        if (canFormatJson) viewerActions.append(jsonViewToggle('viewer-toggle-json-view', value));
        viewerDisplay.append(expandedPre);
        viewer.showModal();
        viewerClose.focus();
      });
      if (kind === 'binary') valueSection.append(el('p', 'field-hint', 'Binary values are shown in Base64.'));
      if (value.versionId) valueSection.append(el('p', 'version-id mono', `AWSCURRENT · ${value.versionId}`));
    } else if (selected.valueLoading) valueSection.append(loadingIndicator('Loading secret value…', 'value-placeholder'));
    if (selected.valueError) valueSection.append(errorNotice(selected.valueError));
    target.append(valueSection);
    if (state.writeEnabled) {
      const actionButton = (action: 'edit' | 'renameSecret' | 'delete') => {
        const { title, trigger } = editorActions[action];
        const control = button(title, action === 'delete' ? 'button danger-outline' : 'button secondary');
        control.id = trigger;
        control.setAttribute('aria-haspopup', 'dialog');
        control.disabled = state.mutationLoading || selected.metadataLoading || (action === 'edit' && selected.valueLoading);
        control.addEventListener('click', () => openEditor(action));
        return control;
      };
      valueActions.append(actionButton('edit'));
      const actions = el('div', 'secret-actions');
      actions.append(actionButton('renameSecret'), actionButton('delete'));
      target.append(actions);
    }
  }

  function renderWriteFeedback(state: SessionState): void {
    const feedback = query('#write-feedback');
    feedback.replaceChildren();
    if (state.mutationNotice || state.mutationFailures?.length) {
      const notice = el('div', state.mutationFailures?.length ? 'notice error' : 'notice success');
      if (state.mutationNotice) {
        const message = el('div', '', state.mutationNotice);
        message.setAttribute('role', 'status');
        notice.append(message);
      }
      if (state.mutationFailures?.length) {
        const details = el('details', 'mutation-failures');
        details.append(el('summary', '', 'View failure details'));
        const failures = el('ul');
        for (const { name, message } of state.mutationFailures) {
          const item = el('li');
          item.append(el('strong', '', name), el('div', '', message));
          failures.append(item);
        }
        details.append(failures);
        notice.append(details);
      }
      feedback.append(notice);
    }
    if (!editor && state.mutationError) feedback.append(errorNotice(state.mutationError));
    if (state.mutationProgress) feedback.append(loadingIndicator(state.mutationProgress));
    else if (!editor && state.mutationLoading) feedback.append(loadingIndicator('Waiting for AWS…'));
  }

  function renderWorkspace(state: SessionState): void {
    content.innerHTML = `
      <section class="workspace">
        <div class="page-heading">
          <h1>Secrets<span id="secret-count" class="count-badge"></span></h1>
          <div class="list-toolbar">
            <label class="search-field">
              ${icons.search}
              <input id="search" type="search" aria-label="Search secrets" title="Search by name or description" autocomplete="off" spellcheck="false" placeholder="Search secrets" />
              <span id="search-count" role="status"></span>
            </label>
            <button id="refresh" class="icon-button" type="button" aria-label="Refresh secrets" title="Refresh secrets">${icons.refresh}</button>
          </div>
          <div class="view-switch" role="group" aria-label="Secret view">
            <button type="button" id="folders-view">${icons.folder}Folders</button>
            <button type="button" id="list-view">${icons.list}List</button>
          </div>
          <div class="page-actions">
            <span id="access-mode" class="access-mode${state.writeEnabled ? ' is-write-enabled' : ''}">${state.writeEnabled ? 'Write mode' : 'Read-only'}</span>
            <button id="create-secret" class="button primary" type="button" aria-haspopup="dialog">Create secret</button>
          </div>
        </div>
        <div id="write-feedback"></div>
        <div class="workspace-grid">
          <section class="secrets-panel">
            <div id="list-notice"></div>
            <div class="list-column-heading"><span>Name</span><span>Last changed</span></div>
            <div id="secret-list" class="secret-list"></div>
          </section>
          <aside id="details" class="details-panel" aria-label="Secret details"></aside>
        </div>
      </section>`;
    const create = query<HTMLButtonElement>('#create-secret');
    create.disabled = !state.writeEnabled || state.mutationLoading;
    if (!state.writeEnabled) create.title = 'Enable Write mode in Settings to create a secret';
    create.addEventListener('click', () => openEditor('create'));
    renderWriteFeedback(state);
    const searchInput = content.querySelector<HTMLInputElement>('#search')!;
    searchInput.value = search;
    const list = content.querySelector<HTMLElement>('#secret-list')!;
    list.setAttribute('aria-busy', String(state.listLoading));
    const complete = isListComplete(state);
    const total = `${state.secrets.length}${complete ? '' : '+'}`;
    query('#secret-count').textContent = total;
    const refresh = content.querySelector<HTMLButtonElement>('#refresh')!;
    if (state.listLoading) {
      const progress = loadingIndicator('Loading secrets…');
      progress.id = 'list-loading';
      refresh.setAttribute('aria-label', 'Loading secrets…');
      refresh.replaceChildren(progress);
    }
    refresh.disabled = state.listLoading || Boolean(state.mutationProgress);
    refresh.addEventListener('click', () => void session.refresh());
    if (state.listError) {
      const notice = errorNotice(state.listError);
      const retry = button('Retry', 'button subtle');
      retry.addEventListener('click', () => void session.retryList());
      notice.append(retry);
      content.querySelector('#list-notice')!.append(notice);
    }
    const secretButton = (secret: SecretSummary) => {
      const selected = state.selected?.summary.arn === secret.arn;
      const row = button('', selected ? 'secret-row selected' : 'secret-row');
      row.dataset.secretArn = secret.arn;
      row.title = listView && secret.description ? `${secret.name}\n${secret.description}` : secret.name;
      row.setAttribute('aria-label', `Open secret ${secret.name}`);
      row.setAttribute('aria-pressed', String(selected));
      const text = el('span', 'secret-row-text');
      const name = listView ? secret.name : secret.name.slice(secret.name.lastIndexOf('/') + 1) || '/';
      text.append(el('span', 'secret-name', name));
      if (secret.description) text.append(el('span', 'secret-row-description', secret.description));
      if (!listView) row.append(icon('lock', 'row-icon'));
      row.append(text);
      if (!listView) row.append(el('span', 'secret-date', date(secret.changedAt, shortDateFormat)));
      row.addEventListener('click', () => {
        void session.selectSecret(secret);
        // Opening details can shrink the list on a small screen.
        const selectedRow = content.querySelector('.secret-row.selected');
        (selectedRow?.closest('tr') ?? selectedRow)?.scrollIntoView({ block: 'nearest' });
      });
      return row;
    };
    const renderTable = (matches: SecretSummary[]) => {
      const table = el('table', 'secret-table');
      table.setAttribute('aria-label', 'Secrets');
      const header = table.createTHead().insertRow();
      for (const [key, label] of columns) {
        const th = el('th');
        th.scope = 'col';
        const sort = button(label, 'column-sort');
        sort.id = `sort-${key}`;
        if (key === 'accessedAt') sort.title = `Last accessed in ${state.region} (UTC)`;
        const active = sortKey === key;
        if (active) th.setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
        sort.append(icon(active ? 'arrow' : 'sort'));
        sort.addEventListener('click', () => {
          ascending = active ? !ascending : true;
          sortKey = key;
          renderList();
          list.scrollTop = 0;
          query(`#${sort.id}`).focus({ preventScroll: true });
        });
        th.append(sort);
        header.append(th);
      }
      const body = table.createTBody();
      const today = Math.floor(Date.now() / 86_400_000);
      matches.sort((a, b) => compareSecrets(a, b, sortKey, ascending));
      for (const secret of matches) {
        const row = body.insertRow();
        row.insertCell().append(secretButton(secret));
        row.insertCell().append(listDate(secret.createdAt));
        row.insertCell().append(listDate(secret.changedAt));
        const access = row.insertCell();
        access.append(secret.accessedAt ? listDate(secret.accessedAt, listAccessDateFormat) : 'Never');
        if (secret.accessedAt && Number.isFinite(secret.accessedAt.getTime())) {
          const day = Math.floor(secret.accessedAt.getTime() / 86_400_000);
          access.append(' ', el('span', 'access-age', `(${relativeDays.format(day - today, 'day')})`));
        }
      }
      list.append(table);
    };
    const renderList = () => {
      list.replaceChildren();
      const term = search.trim().toLocaleLowerCase();
      const matches = state.secrets.filter((secret) => !term || `${secret.name} ${secret.description}`.toLocaleLowerCase().includes(term));
      query('#search-count').textContent = term ? `${matches.length} of ${total}` : '';
      let folderIndex = 0;
      const renderFolderActions = (path: string, header: HTMLElement, id: string) => {
        const trigger = button('', 'folder-menu-trigger', 'more');
        const label = `Folder actions for ${path}`;
        trigger.dataset.folderPrefix = path;
        trigger.setAttribute('aria-label', label);
        trigger.setAttribute('aria-controls', id);
        trigger.title = complete ? label : 'Available after the full secret list loads';
        trigger.disabled = !complete || state.mutationLoading;

        const menu = el('div', 'folder-menu');
        menu.id = id;
        menu.setAttribute('role', 'group');
        menu.setAttribute('aria-label', label);
        if (useFolderPopover) {
          menu.setAttribute('popover', 'auto');
          trigger.setAttribute('popovertarget', id);
        } else {
          menu.hidden = true;
          trigger.setAttribute('aria-expanded', 'false');
          trigger.addEventListener('click', () => {
            menu.hidden = !menu.hidden;
            trigger.setAttribute('aria-expanded', String(!menu.hidden));
            if (!menu.hidden) menu.querySelector('button')?.focus({ preventScroll: true });
          });
        }
        const isOpen = () => useFolderPopover ? menu.matches(':popover-open') : !menu.hidden;
        const closeMenu = () => {
          if (useFolderPopover) menu.hidePopover();
          else {
            menu.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
          }
        };
        header.addEventListener('keydown', (event) => {
          if (event.key !== 'Escape' || !isOpen()) return;
          event.preventDefault();
          event.stopPropagation();
          closeMenu();
          trigger.focus({ preventScroll: true });
        });
        header.addEventListener('focusout', (event) => {
          if (event.relatedTarget instanceof Node && !header.contains(event.relatedTarget) && isOpen()) closeMenu();
        });
        const addAction = (action: FolderAction, text: string) => {
          const control = button(text, action === 'deleteFolder' ? 'folder-menu-item is-danger' : 'folder-menu-item');
          control.dataset.folderAction = editorActions[action].trigger;
          control.dataset.folderPrefix = path;
          control.setAttribute('aria-haspopup', 'dialog');
          control.disabled = trigger.disabled;
          control.addEventListener('click', () => {
            if (!isOpen()) return;
            closeMenu();
            trigger.focus({ preventScroll: true });
            openEditor(action, path);
          });
          menu.append(control);
        };
        addAction('renameFolder', 'Rename folder');
        addAction('cloneFolder', 'Clone folder');
        addAction('deleteFolder', 'Schedule deletion');
        if (useFolderPopover) menu.querySelector('button')!.autofocus = true;
        header.append(trigger, menu);
      };
      const renderFolder = (folder: SecretFolder, target: HTMLElement) => {
        for (const child of [...folder.folders.values()].sort((a, b) => a.name.localeCompare(b.name))) {
          const entry = el('div', 'secret-folder');
          const header = el('div', 'folder-header');
          const disclosure = button('', 'folder-row');
          disclosure.dataset.folderPath = child.path;
          disclosure.title = child.path;
          const count = el('span', 'folder-count', String(child.count));
          count.setAttribute('aria-label', `${child.count} ${term ? 'matching' : 'loaded'} secrets`);
          disclosure.append(icon('chevron', 'folder-chevron'), icon('folder', 'folder-icon'), el('span', 'folder-name', child.name || '/'), count);
          const children = el('div', 'folder-children');
          children.id = `folder-children-${++folderIndex}`;
          disclosure.setAttribute('aria-controls', children.id);
          const setExpanded = (expanded: boolean) => {
            disclosure.setAttribute('aria-expanded', String(expanded));
            children.hidden = !expanded;
          };
          setExpanded(Boolean(term) || expandedFolders.has(child.path));
          disclosure.addEventListener('click', () => {
            const expanded = Boolean(children.hidden);
            setExpanded(expanded);
            if (term) return;
            if (expanded) expandedFolders.add(child.path);
            else expandedFolders.delete(child.path);
          });
          header.append(disclosure);
          if (state.writeEnabled) renderFolderActions(child.path, header, `folder-menu-${folderIndex}`);
          renderFolder(child, children);
          entry.append(header, children);
          target.append(entry);
        }
        for (const secret of folder.secrets) target.append(secretButton(secret));
      };
      if (listView) renderTable(matches);
      else renderFolder(buildSecretTree(matches), list);
      if (!matches.length) {
        const empty = el('div', 'list-empty');
        const message = state.listLoading ? 'Loading secrets…' : term ? 'No secrets found' : state.listError ? 'Secret list unavailable' : 'No secrets in this region';
        if (!state.listLoading) empty.append(icon('search', 'empty-icon'));
        empty.append(el('h3', '', message));
        if (complete) empty.append(el('p', '', term ? 'Try a different search.' : 'Choose another region or check your AWS account.'));
        list.append(empty);
      }
    };
    searchInput.addEventListener('input', () => {
      search = searchInput.value;
      renderList();
      list.scrollTop = 0;
    });
    const folders = query('#folders-view');
    const flat = query('#list-view');
    const details = query('#details');
    const setView = (showList: boolean) => {
      listView = showList;
      folders.setAttribute('aria-pressed', String(!listView));
      flat.setAttribute('aria-pressed', String(listView));
      query('.workspace-grid').classList.toggle('list-view', listView);
      query('.list-column-heading').hidden = listView;
      renderList();
      list.scrollTop = 0;
    };
    folders.addEventListener('click', () => setView(false));
    flat.addEventListener('click', () => setView(true));
    setView(listView);
    renderDetails(state, details);
  }

  const unsubscribe = session.subscribe((state, change) => {
    if (change === 'mutation-feedback-cleared') {
      if (state.status === 'connected') renderWriteFeedback(state);
      if (editor) renderEditorFeedback(state);
      return;
    }
    if (viewedValue && viewedValue !== state.selected?.value) closeViewer();
    if (!state.selected?.value) showFormattedJson = false;
    const context = `${state.region}:${state.identity?.arn ?? ''}`;
    const regionChangedOnLogin = state.status === 'disconnected' && context !== displayedContext
      && content.querySelector('#connect-form[aria-busy="false"]');
    if (context !== displayedContext) {
      search = '';
      expandedFolders.clear();
      listView = false;
      sortKey = 'accessedAt';
      ascending = true;
      displayedContext = context;
    }
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && content.contains(active) ? active : undefined;
    const focusedFolderPrefix = focused?.dataset.folderPrefix;
    const focusedFolder = focused?.dataset.folderPath ?? focusedFolderPrefix;
    const focusedSecret = focused?.dataset.secretArn;
    const scrollTop = content.querySelector('#secret-list')?.scrollTop ?? 0;
    updateRegion(state);
    query('#logout').hidden = state.status === 'disconnected';
    const identity = query('#identity');
    query('.session-summary').hidden = !state.identity;
    identity.replaceChildren();
    if (state.identity) {
      identity.append(el('span', 'account-id mono', state.identity.account), el('span', 'identity-name', state.identity.name));
      identity.title = state.identity.arn;
    } else { identity.title = ''; }
    const connected = state.status === 'connected';
    settings.hidden = !connected;
    if (!connected) settings.open = false;
    autoReveal.checked = state.autoReveal;
    writeMode.checked = state.writeEnabled;
    writeMode.disabled = state.mutationLoading;
    const expirationText = connected && state.expiration ? `Expires at ${date(state.expiration)}` : '';
    if (sessionNote.textContent !== expirationText) sessionNote.textContent = expirationText;
    sessionNote.hidden = !expirationText;
    if (connected) renderWorkspace(state);
    else if (!regionChangedOnLogin) renderLogin(state);
    const list = content.querySelector('#secret-list');
    if (list) list.scrollTop = scrollTop;
    const restoredMenu = focusedFolderPrefix === undefined ? undefined : folderMenuButton(focusedFolderPrefix);
    if (restoredMenu && !restoredMenu.disabled) restoredMenu.focus({ preventScroll: true });
    else if (focusedFolder !== undefined || focusedSecret !== undefined) {
      const target = [...content.querySelectorAll<HTMLElement>('[data-folder-path], [data-secret-arn]')].find((node) =>
        (focusedFolder !== undefined && node.dataset.folderPath === focusedFolder) ||
        (focusedSecret !== undefined && node.dataset.secretArn === focusedSecret));
      target?.focus({ preventScroll: true });
    }
    if (connected && focused?.id) content.querySelector<HTMLElement>(`#${CSS.escape(focused.id)}`)?.focus({ preventScroll: true });
    if (editor) {
      const targetChanged = !('prefix' in editor) && editor.action !== 'create'
        && (state.selected?.summary.arn !== editor.arn || state.selected?.metadata?.deletedAt
          || (editor.action === 'edit' && state.selected?.metadataLoading));
      // A successful rename selects the new secret while the operation is still finishing.
      const renaming = editor.action === 'renameSecret' && state.mutationLoading;
      if (!state.writeEnabled || state.region !== editor.region || (targetChanged && !renaming)) closeEditor(state.writeEnabled);
      else renderEditorFeedback(state);
    }
  });
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || editor || viewer.open) return;
    if (settings.open) {
      event.preventDefault();
      settings.open = false;
      settingsTrigger.focus({ preventScroll: true });
    } else if (session.state.selected) session.closeSecret();
  };
  root.addEventListener('keydown', escape);
  return () => {
    unsubscribe();
    document.removeEventListener('click', dismissSettings);
    document.removeEventListener('visibilitychange', clearDialogsWhenHidden);
    root.removeEventListener('keydown', escape);
    closeViewer();
    closeEditor();
    root.replaceChildren();
  };
}
