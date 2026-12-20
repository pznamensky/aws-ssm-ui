// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Storage } from 'happy-dom';
import { Session } from '../src/session';
import { createApp } from '../src/view';
import { AUTO_REVEAL_STORAGE_KEY, REGION_STORAGE_KEY, savedAutoReveal } from '../src/config';
import { accessKeys, apiFixture, credentials, deferred, metadata, secret } from './helpers';
import type { Identity, SecretMetadata, SecretSummary, SecretValue } from '../src/types';

beforeEach(() => {
  // Node 25 exposes its own Web Storage; use the browser environment's storage.
  vi.stubGlobal('localStorage', new Storage());
  vi.stubGlobal('sessionStorage', new Storage());
});
afterEach(() => { document.body.replaceChildren(); localStorage.clear(); sessionStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('browser UI privacy', () => {
  it('renders untrusted secret content as text and removes it on close', async () => {
    const payload = '<img src="https://example.com/leak" onerror="alert(1)">';
    const api = apiFixture();
    api.value.mockResolvedValue({ text: payload, kind: 'text', stages: [] });
    api.describe.mockResolvedValue({ ...metadata, description: payload, tags: [{ key: payload, value: payload }] });
    const root = document.createElement('div');
    document.body.append(root);
    const session = new Session(() => api, 'eu-west-1');
    const unmount = createApp(root, session);
    await session.connect(credentials);
    await session.selectSecret({ ...secret, name: payload });
    await session.revealValue();
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('.secret-value')?.textContent).toBe(payload);
    session.closeSecret();
    expect(root.querySelector('.secret-value')).toBeNull();
    expect(root.textContent).not.toContain(payload);
    session.disconnect();
    unmount();
  });

  it('highlights raw and formatted JSON without changing its tokens', async () => {
    const raw = ' \r\n{"id" :9007199254740993,"id":-1e-3,"items":["<img src=x>","\\u0061",true,false,null]} ';
    const formatted = [
      '{',
      '  "id": 9007199254740993,',
      '  "id": -1e-3,',
      '  "items": [',
      '    "<img src=x>",',
      '    "\\u0061",',
      '    true,',
      '    false,',
      '    null',
      '  ]',
      '}',
    ].join('\n');
    const api = apiFixture();
    api.value.mockResolvedValue({ text: raw, kind: 'text', stages: [] });
    const root = document.createElement('div');
    document.body.append(root);
    const session = new Session(() => api, 'eu-west-1');
    const unmount = createApp(root, session);
    const action = (label: string) => [...root.querySelectorAll('button')].find((button) => button.textContent === label)!;
    const displayedValue = () => root.querySelector('.secret-value')?.textContent;
    const highlighted = (className: string) => [...root.querySelectorAll(`.secret-value .${className}`)].map((node) => node.textContent);

    await session.connect(credentials);
    await session.selectSecret(secret);
    await session.revealValue();
    expect(displayedValue()).toBe(raw);
    expect(highlighted('json-key')).toEqual(['"id"', '"id"', '"items"']);
    expect(highlighted('json-number')).toEqual(['9007199254740993', '-1e-3']);
    expect(highlighted('json-string')).toEqual(['"<img src=x>"', '"\\u0061"']);
    expect(highlighted('json-literal')).toEqual(['true', 'false', 'null']);

    action('Show formatted JSON').click();
    expect(displayedValue()).toBe(formatted);
    expect(highlighted('json-key')).toEqual(['"id"', '"id"', '"items"']);
    expect(root.querySelector('img')).toBeNull();

    action('Show raw JSON').click();
    expect(displayedValue()).toBe(raw);
    action('Show formatted JSON').click();
    session.closeSecret();
    expect(displayedValue()).toBeUndefined();
    await session.selectSecret(secret);
    await session.revealValue();
    expect(displayedValue()).toBe(raw);
    session.disconnect();
    unmount();
  });

  it('shares the JSON format between the compact and expanded views and clears the viewer when hidden', async () => {
    const raw = '{"items":[' + Array.from({ length: 400 }, (_, index) => index).join(',') + ']}';
    const api = apiFixture();
    api.value.mockResolvedValue({ text: raw, kind: 'text', stages: ['AWSCURRENT'] });
    const root = document.createElement('div');
    document.body.append(root);
    const session = new Session(() => api, 'eu-west-1');
    const unmount = createApp(root, session);
    const expand = () => root.querySelector<HTMLButtonElement>('#expand-value');
    const viewer = () => root.querySelector<HTMLDialogElement>('#secret-viewer')!;
    const viewerValue = () => viewer().querySelector('.secret-value')?.textContent;
    const viewerToggle = () => viewer().querySelector<HTMLButtonElement>('#viewer-toggle-json-view')!;
    try {
      await session.connect(credentials);
      await session.selectSecret(secret);
      expect(expand()).toBeNull();
      await session.revealValue();
      root.querySelector<HTMLButtonElement>('#toggle-json-view')!.click();
      const formatted = root.querySelector('#details .secret-value')!.textContent;
      expect(formatted).not.toBe(raw);

      expand()!.focus();
      expand()!.click();
      expect(viewer().open).toBe(true);
      expect(viewerValue()).toBe(formatted);
      expect(viewerToggle().textContent).toBe('Show raw JSON');
      session.setWriteEnabled(true);
      viewerToggle().click();
      expect(viewerValue()).toBe(raw);
      expect(viewerToggle().textContent).toBe('Show formatted JSON');
      viewer().dispatchEvent(new Event('cancel', { cancelable: true }));
      expect(viewer().open).toBe(false);
      expect(viewer().querySelector('.secret-value')).toBeNull();
      expect(root.querySelector('#details .secret-value')?.textContent).toBe(raw);
      expect(root.querySelector('#toggle-json-view')?.textContent).toBe('Show formatted JSON');
      expect(document.activeElement).toBe(expand());

      expand()!.click();
      expect(viewerValue()).toBe(raw);
      viewerToggle().click();
      expect(viewerValue()).toBe(formatted);
      expect(viewerToggle().textContent).toBe('Show raw JSON');
      expect(api.value).toHaveBeenCalledOnce();
      const hide = viewer().querySelector<HTMLButtonElement>('#viewer-hide-value')!;
      expect(hide.textContent).toBe('Hide value');
      hide.click();
      expect(viewer().open).toBe(false);
      expect(root.querySelector('.secret-value')).toBeNull();
      expect(expand()).toBeNull();
    } finally {
      session.disconnect();
      unmount();
    }
  });

  it('copies the full name, ARN and raw revealed value on request', async () => {
    const name = `dev/${'long-secret-name-'.repeat(8)}example`;
    const arn = secret.arn.replace(secret.name, name);
    const raw = ' {"example":true,"items":[1,2]}\n';
    const api = apiFixture();
    api.describe.mockResolvedValue({ ...metadata, name, arn });
    api.value.mockResolvedValue({ text: raw, kind: 'text', stages: ['AWSCURRENT'] });
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const root = document.createElement('div');
    document.body.append(root);
    const session = new Session(() => api, 'eu-west-1');
    const unmount = createApp(root, session);
    const copyButton = (field: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="Copy secret ${field}"]`);
    const copyStatus = () => [...root.querySelectorAll('#details [role="status"], #details [aria-live="polite"]')]
      .map((element) => element.textContent).join(' ');
    try {
      await session.connect(credentials);
      await session.selectSecret({ ...secret, name, arn });
      expect(root.querySelector('.secret-path')?.textContent).toBe('dev/');
      expect(root.querySelector('.secret-basename')?.textContent).toBe(name.slice(4));
      expect(root.querySelector('.secret-title')?.getAttribute('title')).toBe(name);
      expect(root.querySelector('.arn-text')?.getAttribute('title')).toBe(arn);
      expect(copyButton('name')?.nextElementSibling?.textContent).toBe(name);
      expect(copyButton('ARN')?.nextSibling?.textContent).toBe(arn);
      expect(copyButton('value')).toBeNull();
      expect(writeText).not.toHaveBeenCalled();

      copyButton('name')!.click();
      await vi.waitFor(() => expect(copyStatus()).toMatch(/copied/i));
      copyButton('ARN')!.click();
      expect(writeText.mock.calls).toEqual([[name], [arn]]);
      expect(api.value).not.toHaveBeenCalled();

      await session.revealValue();
      expect(copyButton('value')?.nextElementSibling).toBe(root.querySelector('.secret-value'));
      root.querySelector<HTMLButtonElement>('#toggle-json-view')!.click();
      expect(root.querySelector('.secret-value')?.textContent).not.toBe(raw);
      copyButton('value')!.click();
      await vi.waitFor(() => expect(copyStatus()).toMatch(/copied/i));
      expect(writeText).toHaveBeenLastCalledWith(raw);

      writeText.mockRejectedValueOnce(new Error('Platform clipboard denied'));
      copyButton('value')!.click();
      await vi.waitFor(() => expect(copyStatus()).toMatch(/could not copy|unable to copy|copy failed/i));
      expect(copyStatus()).not.toContain(raw.trim());
      expect(copyStatus()).not.toContain('Platform clipboard denied');

      session.hideValue();
      expect(copyButton('value')).toBeNull();
      expect(root.querySelector('.secret-value')).toBeNull();
      expect(writeText.mock.calls).toEqual([[name], [arn], [raw], [raw]]);
    } finally {
      session.disconnect();
      unmount();
    }
  });

  it('stores the selected region without credentials or secret values', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const session = new Session(() => apiFixture(), 'eu-west-1');
    const unmount = createApp(root, session);
    await session.connect(credentials);
    await session.selectSecret(secret);
    await session.revealValue();
    const region = root.querySelector<HTMLSelectElement>('#region')!;
    region.value = 'us-east-1';
    region.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(session.state.listLoading).toBe(false));
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem(REGION_STORAGE_KEY)).toBe('us-east-1');
    expect(sessionStorage.length).toBe(0);
    expect(root.querySelector('.secret-value')).toBeNull();
    session.disconnect();
    expect(root.textContent).not.toContain('123456789012');
    unmount();
  });

  it('reveals open secrets when auto-reveal is enabled and still lets users clear them', async () => {
    const other = { ...secret, name: 'other', arn: `${secret.arn}-other` };
    const api = apiFixture();
    api.list.mockResolvedValue({ secrets: [secret, other] });
    api.value.mockResolvedValueOnce({ kind: 'text', text: 'first-secret-value', stages: [] })
      .mockResolvedValueOnce({ kind: 'text', text: 'other-secret-value', stages: [] });
    const root = document.createElement('div');
    document.body.append(root);
    const session = new Session(() => api, 'eu-west-1');
    const unmount = createApp(root, session);
    const toggle = () => root.querySelector<HTMLInputElement>('#auto-reveal')!;
    const displayedValue = () => root.querySelector('.secret-value')?.textContent;
    try {
      await session.connect(credentials);
      await session.selectSecret(secret);
      expect(toggle().checked).toBe(false);
      expect(toggle().getAttribute('role')).toBe('switch');
      expect(toggle().labels?.[0]?.textContent?.trim()).toBe('Auto-reveal values');
      expect(api.value).not.toHaveBeenCalled();
      expect(displayedValue()).toBeUndefined();

      toggle().focus();
      toggle().click();
      await vi.waitFor(() => expect(displayedValue()).toBe('first-secret-value'));
      expect(document.activeElement).toBe(toggle());
      expect(savedAutoReveal()).toBe(true);
      expect(localStorage.length).toBe(1);
      expect(localStorage.getItem(AUTO_REVEAL_STORAGE_KEY)).toBe('true');
      expect(sessionStorage.length).toBe(0);

      [...root.querySelectorAll<HTMLButtonElement>('.value-section button')]
        .find((button) => button.textContent?.trim() === 'Hide value')!.click();
      expect(displayedValue()).toBeUndefined();
      expect(toggle().checked).toBe(true);

      root.querySelector<HTMLButtonElement>(`.secret-row[data-secret-arn="${other.arn}"]`)!.click();
      await vi.waitFor(() => expect(displayedValue()).toBe('other-secret-value'));
      expect(api.value.mock.calls.map(([arn]) => arn)).toEqual([secret.arn, other.arn]);

      toggle().click();
      expect(toggle().checked).toBe(false);
      expect(displayedValue()).toBeUndefined();
      expect(savedAutoReveal()).toBe(false);
    } finally {
      session.disconnect();
      unmount();
    }
  });

  it('restores auto-reveal for a new app session without fetching secrets on connect', async () => {
    localStorage.setItem(AUTO_REVEAL_STORAGE_KEY, 'true');
    const api = apiFixture();
    const root = document.createElement('div');
    document.body.append(root);
    const session = new Session(() => api, 'eu-west-1', savedAutoReveal());
    const unmount = createApp(root, session);
    try {
      await session.connect(credentials);
      expect(root.querySelector<HTMLInputElement>('#auto-reveal')?.checked).toBe(true);
      expect(api.value).not.toHaveBeenCalled();
      await session.selectSecret(secret);
      expect(root.querySelector('.secret-value')?.textContent).toBe('synthetic-value');
    } finally {
      session.disconnect();
      unmount();
    }
  });

  it('clears credentials only when switching to a different input method', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const session = new Session(() => apiFixture(), 'eu-west-1');
    const unmount = createApp(root, session);
    try {
      const manual = root.querySelector<HTMLButtonElement>('#manual-tab')!;
      const paste = root.querySelector<HTMLButtonElement>('#paste-tab')!;
      const key = root.querySelector<HTMLInputElement>('#secret-key')!;
      const block = root.querySelector<HTMLTextAreaElement>('#credentials-block')!;
      key.value = credentials.secretAccessKey;
      manual.click();
      expect(key.value).toBe(credentials.secretAccessKey);
      paste.click();
      expect(key.value).toBe('');
      block.value = JSON.stringify(credentials);
      paste.click();
      expect(block.value).toBe(JSON.stringify(credentials));
      manual.click();
      expect(block.value).toBe('');
    } finally {
      unmount();
    }
  });

  it('clears the credential form immediately upon connecting', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const session = new Session(() => apiFixture(), 'eu-west-1');
    const unmount = createApp(root, session);
    root.querySelector<HTMLInputElement>('#access-key')!.value = credentials.accessKeyId;
    root.querySelector<HTMLInputElement>('#secret-key')!.value = credentials.secretAccessKey;
    root.querySelector<HTMLTextAreaElement>('#session-token')!.value = credentials.sessionToken;
    const form = root.querySelector<HTMLFormElement>('#connect-form')!;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(form.querySelector<HTMLInputElement>('#secret-key')!.value).toBe('');
    await vi.waitFor(() => expect(session.state.status).toBe('connected'));
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    session.disconnect();
    unmount();
  });

  it('copies the AWS CLI command without changing or submitting pasted credentials', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const session = new Session(() => apiFixture(), 'eu-west-1');
    const unmount = createApp(root, session);
    const writeText = vi.spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Clipboard unavailable'));
    try {
      root.querySelector<HTMLButtonElement>('#paste-tab')!.click();
      const input = root.querySelector<HTMLTextAreaElement>('#credentials-block')!;
      const pasted = JSON.stringify(credentials);
      input.value = pasted;
      const submit = vi.fn();
      root.querySelector<HTMLFormElement>('#connect-form')!.addEventListener('submit', submit);
      const copy = root.querySelector<HTMLButtonElement>('#paste-fields #copy-command')!;
      const status = root.querySelector('#copy-command-status')!;
      expect(copy.type).toBe('button');

      copy.click();
      await vi.waitFor(() => expect(status.textContent).toBe('Copied.'));
      copy.click();
      await vi.waitFor(() => expect(status.textContent).toBe('Could not copy. Select the command to copy it manually.'));

      const command = 'aws configure export-credentials --format env';
      expect(writeText.mock.calls).toEqual([[command], [command]]);
      expect(input.value).toBe(pasted);
      expect(submit).not.toHaveBeenCalled();
    } finally {
      session.disconnect();
      unmount();
    }
  });
});

describe('write mode', () => {
  let root: HTMLElement;
  let session: Session;
  let api: ReturnType<typeof apiFixture>;
  let unmount: () => void;

  function action(label: string, target = root): HTMLButtonElement | undefined {
    return [...target.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.trim() === label && !button.closest('[hidden], dialog:not([open])'));
  }

  function toggle(): HTMLInputElement {
    return root.querySelector<HTMLInputElement>('#write-mode')!;
  }

  function dialog(): HTMLDialogElement {
    return root.querySelector<HTMLDialogElement>('dialog[open]')!;
  }

  function field(label: string): HTMLInputElement | HTMLTextAreaElement {
    const fields = [...dialog().querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')];
    return fields.find((input) => [...input.labels ?? []].some((element) => element.textContent?.trim().startsWith(label)))!;
  }

  beforeEach(async () => {
    root = document.createElement('div');
    document.body.append(root);
    api = apiFixture();
    session = new Session(() => api, 'eu-west-1');
    unmount = createApp(root, session);
    await session.connect(credentials);
  });

  afterEach(() => { session.disconnect(); unmount(); });

  it('shows metadata directly and puts value controls above the revealed value', async () => {
    api.describe.mockResolvedValueOnce({ ...metadata, tags: [{ key: 'environment', value: 'test' }] });
    api.value.mockResolvedValueOnce({ kind: 'text', text: '{"example":true}', stages: ['AWSCURRENT'] });
    const toolbar = () => root.querySelector<HTMLElement>('.value-toolbar')!;

    await session.selectSecret(secret);
    const details = root.querySelector('#details')!;
    const metadataLabels = [...details.querySelectorAll('.metadata dt')].map((label) => label.textContent).sort();
    expect(metadataLabels).toEqual(['ARN', 'Changed', 'Created', 'KMS key', 'Last accessed', 'Rotation']);
    expect(details.querySelector('details')).toBeNull();
    expect(details.querySelector('dl.metadata')?.closest('[hidden]')).toBeNull();
    expect(details.textContent).toContain(secret.arn);
    expect(details.textContent).toContain('environment: test');
    expect(action('Edit value', toolbar())).toBeUndefined();
    expect(api.value).not.toHaveBeenCalled();

    toggle().click();
    action('Reveal value', toolbar())!.click();
    await vi.waitFor(() => expect(action('Hide value', toolbar())).toBeDefined());
    expect(action('Show formatted JSON', toolbar())).toBeDefined();
    expect(action('Edit value', toolbar())).toBeDefined();
    const value = root.querySelector('.secret-value')!;
    expect(toolbar().compareDocumentPosition(value) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opts in per region and session without sending write requests', async () => {
    await session.selectSecret(secret);
    expect(toggle().checked).toBe(false);
    expect(action('Create secret')?.disabled).toBe(true);
    action('Create secret')!.click();
    expect(dialog()).toBeNull();
    expect(action('Edit value')).toBeUndefined();
    expect(action('Rename secret')).toBeUndefined();
    expect(action('Schedule deletion')).toBeUndefined();

    toggle().focus();
    toggle().click();
    expect(toggle().checked).toBe(true);
    expect(document.activeElement).toBe(toggle());
    expect(action('Create secret')?.disabled).toBe(false);
    expect(action('Edit value')).toBeDefined();
    expect(action('Rename secret')).toBeDefined();
    expect(action('Schedule deletion')).toBeDefined();
    expect(api.create).not.toHaveBeenCalled();
    expect(api.update).not.toHaveBeenCalled();
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);

    await session.changeRegion('us-east-1');
    expect(toggle().checked).toBe(false);
    expect(action('Create secret')?.disabled).toBe(true);
    toggle().click();
    session.disconnect();
    await session.connect(credentials);
    expect(toggle().checked).toBe(false);
  });

  it('keeps workspace settings accessible separately from secret creation', async () => {
    const settings = root.querySelector<HTMLDetailsElement>('.topbar details#workspace-settings')!;
    const trigger = settings.querySelector<HTMLElement>('summary#settings-trigger')!;
    const autoReveal = settings.querySelector<HTMLInputElement>('#auto-reveal')!;
    const accessMode = () => root.querySelector('.page-heading #access-mode')?.textContent?.trim();
    const create = () => root.querySelector<HTMLButtonElement>('.page-heading #create-secret');

    expect(trigger.textContent?.trim()).toBe('Settings');
    expect(settings.contains(toggle())).toBe(true);
    expect(settings.open).toBe(false);
    expect(accessMode()).toBe('Read-only');
    expect(create()?.disabled).toBe(true);

    trigger.click();
    expect(settings.open).toBe(true);
    autoReveal.focus();
    autoReveal.click();
    await session.selectSecret(secret);
    expect(root.querySelector('#workspace-settings')).toBe(settings);
    expect(settings.open).toBe(true);
    expect(autoReveal.checked).toBe(true);
    expect(document.activeElement).toBe(autoReveal);

    toggle().focus();
    toggle().click();
    expect(settings.open).toBe(true);
    expect(document.activeElement).toBe(toggle());
    expect(accessMode()).toBe('Write mode');
    expect(create()?.disabled).toBe(false);

    toggle().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(settings.open).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(session.state.selected?.summary.arn).toBe(secret.arn);
  });

  it('keeps the create draft across tab switches and clears it after submission succeeds', async () => {
    const value = '<img src=x>\nsample test value';
    toggle().click();
    action('Create secret')!.click();
    const editor = dialog();
    field('Name').value = 'dev/new-secret';
    field('Description').value = 'Synthetic description';
    const draft = field('Value');
    draft.value = value;

    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(editor.open).toBe(true);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));

    expect(dialog()).toBe(editor);
    expect(field('Name').value).toBe('dev/new-secret');
    expect(field('Description').value).toBe('Synthetic description');
    expect(draft.value).toBe(value);
    expect(api.create).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    editor.querySelector('form')!.requestSubmit();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(api.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      name: 'dev/new-secret', description: 'Synthetic description', value: { kind: 'text', text: value },
    }), expect.any(AbortSignal));
    expect(draft.value).toBe('');
    expect(root.querySelector('img')).toBeNull();
    expect(root.textContent).not.toContain(value);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('validates the JSON draft and creates the secret with the original text', async () => {
    toggle().click();
    action('Create secret')!.click();
    field('Name').value = 'dev/new-json-secret';
    const format = dialog().querySelector<HTMLSelectElement>('#secret-format')!;
    const draft = field('Value');
    const form = dialog().querySelector('form')!;
    const syntax = dialog().querySelector('#secret-value-syntax')!;
    format.value = 'json';
    format.dispatchEvent(new Event('change', { bubbles: true }));
    expect(syntax.textContent).toBe('');
    draft.value = '{"id": synthetic-secret}';
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    expect(draft.getAttribute('aria-invalid')).toBe('true');
    expect(syntax.textContent).toBe('Enter valid JSON.');

    form.requestSubmit();
    expect(draft.validationMessage).toBe('Enter valid JSON.');
    expect(api.create).not.toHaveBeenCalled();

    format.value = 'text';
    format.dispatchEvent(new Event('change', { bubbles: true }));
    expect(draft.validationMessage).toBe('');
    expect(syntax.textContent).toBe('');
    format.value = 'json';
    format.dispatchEvent(new Event('change', { bubbles: true }));
    expect(syntax.textContent).toBe('Enter valid JSON.');

    const raw = '{ "id": 9007199254740993 }\n';
    draft.value = raw;
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    expect(draft.validationMessage).toBe('');
    expect(draft.getAttribute('aria-invalid')).toBe('false');
    expect(syntax.textContent).toBe('Valid JSON.');

    const editor = dialog();
    const expand = editor.querySelector<HTMLButtonElement>('#editor-expand')!;
    draft.setSelectionRange(4, 8);
    expand.click();
    expect(dialog()).toBe(editor);
    expect(editor.classList.contains('is-expanded')).toBe(true);
    expect(field('Value')).toBe(draft);
    expect(draft.value).toBe(raw);
    expect([draft.selectionStart, draft.selectionEnd]).toEqual([4, 8]);
    expect(format.value).toBe('json');
    expect(syntax.textContent).toBe('Valid JSON.');
    expect(api.create).not.toHaveBeenCalled();

    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(editor.open).toBe(true);
    expect(editor.classList.contains('is-expanded')).toBe(false);
    expect(draft.value).toBe(raw);
    expect(field('Name').value).toBe('dev/new-json-secret');
    expand.click();
    form.requestSubmit();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(editor.classList.contains('is-expanded')).toBe(false);
    expect(draft.value).toBe('');
    expect(syntax.textContent).toBe('');
    expect(api.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      name: 'dev/new-json-secret',
      value: { kind: 'text', text: raw },
    }), expect.any(AbortSignal));
  });

  it('selects JSON when editing a revealed JSON array and keeps the original text', async () => {
    const raw = '[ {"id":9007199254740993} ]';
    api.value.mockResolvedValue({ text: raw, kind: 'text', stages: [] });
    await session.selectSecret(secret);
    await session.revealValue();
    toggle().click();
    action('Edit value')!.click();

    expect(dialog().querySelector<HTMLSelectElement>('#secret-format')!.value).toBe('json');
    const draft = field('Value');
    const syntax = dialog().querySelector('#secret-value-syntax')!;
    expect(draft.value).toBe(raw);
    expect(syntax.textContent).toBe('Valid JSON.');
    expect(api.value).toHaveBeenCalledOnce();
    draft.value = '{"id":}';
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    expect(syntax.textContent).toBe('Enter valid JSON.');
    action('Save value', dialog())!.click();
    expect(api.update).not.toHaveBeenCalled();

    draft.value = raw;
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    expect(syntax.textContent).toBe('Valid JSON.');
    action('Save value', dialog())!.click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(api.update).toHaveBeenCalledExactlyOnceWith(secret.arn, { kind: 'text', text: raw }, expect.any(String), expect.any(AbortSignal));
  });

  it('keeps the edit draft across tab switches and hides the revealed value', async () => {
    api.value.mockResolvedValue({ text: '{"example":true}', kind: 'text', stages: [] });
    await session.selectSecret(secret);
    await session.revealValue();
    expect(root.querySelector('#details .secret-value')).not.toBeNull();
    toggle().click();
    action('Edit value')!.click();
    const editor = dialog();
    const draft = field('Value');
    const replacement = '{"example":false}';
    draft.value = replacement;
    draft.dispatchEvent(new Event('input', { bubbles: true }));

    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    session.setTabVisible(false);
    expect(editor.open).toBe(true);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    session.setTabVisible(true);

    expect(dialog()).toBe(editor);
    expect(draft.value).toBe(replacement);
    expect(editor.querySelector<HTMLSelectElement>('#secret-format')?.value).toBe('json');
    expect(root.querySelector('#details .secret-value')).toBeNull();
    expect(api.update).not.toHaveBeenCalled();

    action('Save value', editor)!.click();
    await vi.waitFor(() => expect(editor.open).toBe(false));
    expect(api.update).toHaveBeenCalledExactlyOnceWith(secret.arn, { kind: 'text', text: replacement }, expect.any(String), expect.any(AbortSignal));
    expect(draft.value).toBe('');
  });

  it('loads a hidden value into the editor and clears it when write mode ends', async () => {
    const pending = deferred<SecretValue>();
    api.value.mockReturnValueOnce(pending.promise);
    await session.selectSecret(secret);
    toggle().click();
    action('Edit value')!.click();
    const draft = field('Value');
    expect(dialog().textContent).toContain('Loading current value…');
    expect(action('Save value', dialog())!.disabled).toBe(true);
    expect(api.value).toHaveBeenCalledExactlyOnceWith(secret.arn, expect.any(AbortSignal));

    pending.resolve({ text: 'AAEC', kind: 'binary', stages: ['AWSCURRENT'] });
    await vi.waitFor(() => expect(draft.value).toBe('AAEC'));
    expect(dialog().querySelector<HTMLSelectElement>('#secret-format')!.value).toBe('binary');
    expect(action('Save value', dialog())!.disabled).toBe(false);
    expect(session.state.selected?.value).toBeUndefined();
    expect(root.querySelector('.secret-value')).toBeNull();

    const editor = dialog();
    editor.querySelector<HTMLButtonElement>('#editor-expand')!.click();
    expect(editor.classList.contains('is-expanded')).toBe(true);
    draft.value = 'discard this synthetic draft';
    session.setWriteEnabled(false);
    expect(dialog()).toBeNull();
    expect(editor.classList.contains('is-expanded')).toBe(false);
    expect(draft.value).toBe('');
    expect(api.update).not.toHaveBeenCalled();
  });

  it('opens before filling a large revealed value and cancels a queued fill', async () => {
    const raw = 'synthetic\n'.repeat(1024);
    api.value.mockResolvedValue({ text: raw, kind: 'text', stages: [] });
    await session.selectSecret(secret);
    await session.revealValue();
    toggle().click();

    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      const edit = action('Edit value')!;
      edit.click();
      const draft = field('Value');
      expect(dialog().textContent).toContain('Loading current value…');
      expect(action('Save value', dialog())!.disabled).toBe(true);
      vi.advanceTimersToNextFrame();
      expect(draft.value).toBe('');

      action('Cancel', dialog())!.click();
      vi.advanceTimersToNextFrame();
      expect(dialog()).toBeNull();
      expect(draft.value).toBe('');

      edit.click();
      vi.advanceTimersToNextFrame();
      vi.advanceTimersToNextFrame();
      expect(draft.value).toBe(raw);
      expect(action('Save value', dialog())!.disabled).toBe(false);
      expect(api.value).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears save feedback without replacing the secret list or revealed JSON', async () => {
    const value = { kind: 'text', text: '{"synthetic": true}' } as const;
    api.value.mockResolvedValue({ ...value, stages: [] });
    await session.selectSecret(secret);
    toggle().click();
    await session.updateSecret(value);
    await session.revealValue();

    const feedback = root.querySelector('#write-feedback')!;
    const list = root.querySelector('#secret-list')!;
    const jsonKey = root.querySelector('.secret-value .json-key')!;
    expect(feedback.textContent).toBe('Secret value saved.');
    expect(jsonKey.textContent).toBe('"synthetic"');

    action('Edit value')!.click();
    expect(feedback.textContent).toBe('');
    expect(root.querySelector('#secret-list')).toBe(list);
    expect(root.querySelector('.secret-value .json-key')).toBe(jsonKey);
  });

  it('cancels a pending edit read and ignores its late value', async () => {
    const pending = deferred<SecretValue>();
    api.value.mockReturnValueOnce(pending.promise);
    await session.selectSecret(secret);
    toggle().click();
    action('Edit value')!.click();
    const draft = field('Value');

    action('Cancel', dialog())!.click();
    expect(api.value.mock.lastCall?.[1].aborted).toBe(true);
    pending.resolve({ text: 'late synthetic value', kind: 'text', stages: [] });
    await pending.promise;
    await Promise.resolve();
    expect(dialog()).toBeNull();
    expect(draft.value).toBe('');
    expect(session.state.selected?.value).toBeUndefined();
  });

  it('shows a safe read error and lets users enter a replacement', async () => {
    api.value.mockRejectedValueOnce(Object.assign(new Error('sensitive server detail'), { name: 'AccessDeniedException' }));
    await session.selectSecret(secret);
    toggle().click();
    action('Edit value')!.click();

    await vi.waitFor(() => expect(dialog().querySelector('[role="alert"]')?.textContent ?? '').toContain('Could not load the current value'));
    expect(dialog().textContent).toContain('does not have permission');
    expect(root.textContent).not.toContain('sensitive server detail');
    expect(api.update).not.toHaveBeenCalled();

    field('Value').value = 'replacement';
    action('Save value', dialog())!.click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(api.update).toHaveBeenCalledExactlyOnceWith(secret.arn, { kind: 'text', text: 'replacement' }, expect.any(String), expect.any(AbortSignal));
  });

  it('uses a revealed value in the editor and displays permission errors safely', async () => {
    await session.selectSecret(secret);
    await session.revealValue();
    toggle().click();
    action('Edit value')!.click();
    expect(field('Value').value).toBe('synthetic-value');
    api.update.mockRejectedValueOnce(Object.assign(new Error('sensitive server detail'), { name: 'AccessDeniedException' }));
    const draft = field('Value');
    draft.value = 'replacement';

    action('Save value', dialog())!.click();
    await vi.waitFor(() => expect(dialog().textContent).toContain('permission'));
    expect(api.update).toHaveBeenCalledExactlyOnceWith(secret.arn, { kind: 'text', text: 'replacement' }, expect.any(String), expect.any(AbortSignal));
    expect(root.textContent).not.toContain('sensitive server detail');
    expect(draft.value).toBe('replacement');
    action('Cancel', dialog())!.click();
    expect(dialog()).toBeNull();
    expect(draft.value).toBe('');
  });

  it('uses the selected recovery window only after confirming deletion', async () => {
    await session.selectSecret(secret);
    toggle().click();
    action('Schedule deletion')!.click();
    expect(dialog().textContent).toContain(secret.name);
    expect(dialog().textContent).toContain('7 to 30 days');
    expect(field('Recovery window').value).toBe('7');
    field('Recovery window').value = '30';
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    action('Cancel', dialog())!.click();
    expect(api.scheduleDeletion).not.toHaveBeenCalled();

    action('Schedule deletion')!.click();
    expect(field('Recovery window').value).toBe('7');
    field('Recovery window').value = '21';
    action('Schedule deletion', dialog())!.click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(api.scheduleDeletion).toHaveBeenCalledExactlyOnceWith(secret.arn, 21, expect.any(AbortSignal));
    expect(root.querySelector('#write-feedback')?.textContent).toContain('21 days');
    expect(document.activeElement).toBe(root.querySelector('#settings-trigger'));
  });

  it('clears the editor description and failed rename details on disconnect', async () => {
    api.checkCopy.mockRejectedValueOnce(new TypeError());
    await session.selectSecret(secret);
    toggle().click();
    action('Rename secret')!.click();
    const editor = dialog();
    const destination = field('New secret name');
    destination.value = 'dev/renamed';
    action('Rename secret', editor)!.click();
    await vi.waitFor(() => expect(editor.querySelector('[role="alert"]')?.textContent).toContain('dev/renamed'));

    session.disconnect();
    expect(editor.open).toBe(false);
    expect(destination.value).toBe('');
    expect(root.textContent).not.toContain(secret.name);
    expect(root.textContent).not.toContain('dev/renamed');
  });

  it('renames the selected secret using its full name and a recovery window without revealing the value', async () => {
    await session.selectSecret(secret);
    toggle().click();
    action('Rename secret')!.click();
    expect(dialog().querySelector('h2')?.textContent).toBe('Rename secret');
    expect(field('New secret name').value).toBe(secret.name);
    expect(dialog().querySelector<HTMLElement>('#value-fields')?.hidden).toBe(true);
    expect(field('Recovery window').value).toBe('7');
    expect(api.copySecret).not.toHaveBeenCalled();
    action('Cancel', dialog())!.click();
    expect(api.copySecret).not.toHaveBeenCalled();

    action('Rename secret')!.click();
    field('New secret name').value = 'dev/renamed';
    field('Recovery window').value = '14';
    action('Rename secret', dialog())!.click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(api.copySecret).toHaveBeenCalledExactlyOnceWith(secret.arn, 'dev/renamed', expect.any(String), expect.any(AbortSignal));
    expect(api.scheduleDeletion).toHaveBeenCalledExactlyOnceWith(secret.arn, 14, expect.any(AbortSignal));
    expect(api.value).not.toHaveBeenCalled();
    expect(root.querySelector('.secret-title')?.textContent).toBe('dev/renamed');
  });
});

describe('region search', () => {
  let root: HTMLElement;
  let session: Session;
  let unmount: () => void;
  let picker: HTMLElement;
  let input: HTMLInputElement;

  beforeEach(() => {
    // Happy DOM does not implement the Popover API. Model its state and events.
    const openPopovers = new WeakSet<HTMLElement>();
    const matches = HTMLElement.prototype.matches;
    vi.spyOn(HTMLElement.prototype, 'matches').mockImplementation(function (this: HTMLElement, selector) {
      return selector === ':popover-open' ? openPopovers.has(this) : matches.call(this, selector);
    });
    function togglePopover(element: HTMLElement, open: boolean): void {
      const oldState = open ? 'closed' : 'open';
      const newState = open ? 'open' : 'closed';
      element.dispatchEvent(Object.assign(new Event('beforetoggle'), { oldState, newState }));
      if (open) openPopovers.add(element);
      else openPopovers.delete(element);
      element.dispatchEvent(Object.assign(new Event('toggle'), { oldState, newState }));
    }
    Object.defineProperties(HTMLElement.prototype, {
      showPopover: { configurable: true, value(this: HTMLElement) { togglePopover(this, true); } },
      hidePopover: { configurable: true, value(this: HTMLElement) { togglePopover(this, false); } },
    });

    root = document.createElement('div');
    document.body.append(root);
    session = new Session(() => apiFixture(), 'eu-west-1');
    unmount = createApp(root, session);
    picker = root.querySelector<HTMLElement>('#region-picker')!;
    input = root.querySelector<HTMLInputElement>('#region-search')!;
  });

  afterEach(() => {
    session.disconnect();
    unmount();
    Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
    Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover');
  });

  function searchFor(value: string): void {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function press(key: string): void {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }

  function matches(): HTMLElement[] {
    return [...picker.querySelectorAll<HTMLElement>('[role="option"]:not([hidden])')];
  }

  it('filters by region code and name and saves the option chosen with the keyboard', () => {
    expect(root.querySelector<HTMLSelectElement>('#region')?.hidden).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('#region-trigger')?.hidden).toBe(false);
    picker.showPopover();
    expect(matches()).toHaveLength(34);

    searchFor('EU-WEST');
    expect(matches().map((option) => option.dataset.region)).toEqual(['eu-west-1', 'eu-west-2', 'eu-west-3']);

    searchFor('missing region');
    expect(matches()).toHaveLength(0);
    expect(picker.querySelector<HTMLElement>('#region-no-matches')?.hidden).toBe(false);
    press('Enter');
    expect(session.state.region).toBe('eu-west-1');
    expect(localStorage.length).toBe(0);

    searchFor('  lOnDoN  ');
    expect(matches().map((option) => option.dataset.region)).toEqual(['eu-west-2']);
    press('ArrowDown');
    expect(input.getAttribute('aria-activedescendant')).toBe(matches()[0].id);
    expect(session.state.region).toBe('eu-west-1');
    press('Enter');
    expect(session.state.region).toBe('eu-west-2');
    expect(localStorage.getItem(REGION_STORAGE_KEY)).toBe('eu-west-2');
    expect(picker.matches(':popover-open')).toBe(false);
  });

  it('keeps the active tab and entered credentials when choosing a region before connecting', () => {
    root.querySelector<HTMLButtonElement>('#paste-tab')!.click();
    const pasted = JSON.stringify(credentials);
    root.querySelector<HTMLTextAreaElement>('#credentials-block')!.value = pasted;
    root.querySelector<HTMLInputElement>('#expiration')!.value = '2030-04-15T12:30';
    picker.showPopover();
    searchFor('Tokyo');
    press('Enter');
    expect(session.state.region).toBe('ap-northeast-1');
    expect(root.querySelector('#paste-tab')?.getAttribute('aria-selected')).toBe('true');
    expect(root.querySelector<HTMLTextAreaElement>('#credentials-block')?.value).toBe(pasted);
    expect(root.querySelector<HTMLInputElement>('#expiration')?.value).toBe('2030-04-15T12:30');
  });

  it('dismisses the search on Escape and changes region only when a result is chosen', async () => {
    await session.connect(credentials);
    await session.selectSecret(secret);
    await session.revealValue();

    picker.showPopover();
    searchFor('Tokyo');
    press('Escape');
    expect(picker.matches(':popover-open')).toBe(false);
    expect(session.state.region).toBe('eu-west-1');
    expect(root.querySelector('.secret-value')?.textContent).toBe('synthetic-value');
    expect(localStorage.length).toBe(0);

    picker.showPopover();
    expect(input.value).toBe('');
    searchFor('Tokyo');
    matches()[0].click();
    expect(session.state.region).toBe('ap-northeast-1');
    expect(localStorage.getItem(REGION_STORAGE_KEY)).toBe('ap-northeast-1');
    expect(root.querySelector('.secret-value')).toBeNull();
    expect(picker.matches(':popover-open')).toBe(false);
  });
});

it('connects with an IAM access key pair and displays the user name', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const api = apiFixture();
  api.identity.mockResolvedValue({ account: '123456789012', arn: 'arn:aws:iam::123456789012:user/secret-reader', name: 'secret-reader' });
  const factory = vi.fn(() => api);
  const session = new Session(factory, 'eu-west-1');
  const unmount = createApp(root, session);
  try {
    root.querySelector<HTMLInputElement>('#access-key')!.value = accessKeys.accessKeyId;
    root.querySelector<HTMLInputElement>('#secret-key')!.value = accessKeys.secretAccessKey;
    const form = root.querySelector<HTMLFormElement>('#connect-form')!;
    expect(form.checkValidity()).toBe(true);
    form.requestSubmit();

    await vi.waitFor(() => expect(session.state.status).toBe('connected'));
    expect(factory.mock.lastCall).toEqual([accessKeys, 'eu-west-1']);
    expect(root.querySelector('#identity .identity-name')?.textContent).toBe('secret-reader');
    expect(root.querySelector<HTMLElement>('#session-note')?.hidden).toBe(true);
  } finally {
    session.disconnect();
    unmount();
  }
});

it('shows the expiration from pasted AWS CLI environment credentials', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const session = new Session(() => apiFixture(), 'eu-west-1');
  const unmount = createApp(root, session);
  const expiration = new Date(Date.now() + 3_600_000);
  try {
    root.querySelector<HTMLButtonElement>('#paste-tab')!.click();
    root.querySelector<HTMLTextAreaElement>('#credentials-block')!.value = [
      `export AWS_ACCESS_KEY_ID=${credentials.accessKeyId}`,
      `export AWS_SECRET_ACCESS_KEY=${credentials.secretAccessKey}`,
      `export AWS_SESSION_TOKEN=${credentials.sessionToken}`,
      `export AWS_CREDENTIAL_EXPIRATION=${expiration.toISOString().replace('Z', '+00:00')}`,
    ].join('\r\n');
    root.querySelector<HTMLFormElement>('#connect-form')!.dispatchEvent(new Event('submit', { cancelable: true }));

    await vi.waitFor(() => expect(session.state.status).toBe('connected'));
    expect(session.state.expiration).toEqual(expiration);
    expect(root.querySelector('#session-note')?.textContent).toMatch(/^Expires at /);
  } finally {
    session.disconnect();
    unmount();
  }
});

describe('secret browsing', () => {
  let api: ReturnType<typeof apiFixture>;
  let session: Session;
  let root: HTMLElement;
  let unmount: () => void;
  const summary = (name: string): SecretSummary => ({ ...secret, name, arn: `arn:aws:secretsmanager:eu-west-1:123456789012:secret:${name}-AbCdEf` });
  const folderToggle = (path: string) => [...root.querySelectorAll<HTMLButtonElement>('[data-folder-path]')].find((node) => node.dataset.folderPath === path)!;
  const folder = (path: string) => folderToggle(path).closest('.secret-folder')!;
  const isExpanded = (path: string) => folderToggle(path).getAttribute('aria-expanded') === 'true';
  const expand = (path: string) => { if (!isExpanded(path)) folderToggle(path).click(); };
  const searchFor = (term: string) => {
    const input = root.querySelector<HTMLInputElement>('#search')!;
    input.value = term;
    input.dispatchEvent(new Event('input'));
  };
  const folderAction = (prefix: string, action: 'delete' | 'rename' | 'clone') => root.querySelector<HTMLButtonElement>(
    `[data-folder-prefix="${prefix}"][data-folder-action="${action}"]`,
  );
  const folderMenu = (prefix: string) => root.querySelector<HTMLButtonElement>(`.folder-menu-trigger[data-folder-prefix="${prefix}"]`);
  const viewButton = (label: 'Folders' | 'List') => [...root.querySelectorAll('button')].find((node) => node.textContent?.trim() === label)!;
  const column = (label: string) => [...root.querySelectorAll<HTMLButtonElement>('th > button')].find((node) => node.textContent?.trim() === label)!;
  const listNames = () => [...root.querySelectorAll('tbody .secret-name')].map((node) => node.textContent);
  beforeEach(() => {
    api = apiFixture();
    session = new Session(() => api, 'eu-west-1');
    root = document.createElement('div');
    document.body.append(root);
    unmount = createApp(root, session);
  });
  afterEach(() => { session.disconnect(); unmount(); });

  it('uses English labels, dates and credential validation messages', async () => {
    expect(root.querySelector('h1')?.textContent).toBe('Connect to AWS');
    root.querySelector<HTMLFormElement>('#connect-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(root.querySelector('#login-error')?.textContent).toContain('Enter a valid AWS access key ID');
    await session.connect(credentials);
    expect(root.querySelector('h1')?.textContent).toBe('Secrets1');
    expect(root.querySelector('.secret-date')?.textContent).toBe('01 Oct');
    await session.selectSecret(secret);
    await session.revealValue();
    expect(root.textContent).toContain('Hide value');
    expect(root.textContent).not.toMatch(/[А-Яа-яЁё]/);
    expect([...root.querySelectorAll('[aria-label], [placeholder], [title]')].map((node) => [node.getAttribute('aria-label'), node.getAttribute('placeholder'), node.getAttribute('title')].join(' ')).join(' ')).not.toMatch(/[А-Яа-яЁё]/);
  });

  it('shows a connection loader while AWS identity is pending and removes it when connected', async () => {
    const pending = deferred<Identity>();
    api.identity.mockReturnValueOnce(pending.promise);
    const connection = session.connect(credentials);
    expect(root.querySelector('#connect-form')?.getAttribute('aria-busy')).toBe('true');
    expect(root.querySelector('.connection-loading[role="status"]')?.textContent).toBe('Checking your AWS connection…');
    expect(root.querySelector('.connection-loading .spinner')?.getAttribute('aria-hidden')).toBe('true');
    expect(root.querySelector<HTMLButtonElement>('.connect-button')?.disabled).toBe(true);
    pending.resolve({ account: '123456789012', name: 'ReadOnly', arn: 'synthetic-identity' });
    await connection;
    expect(root.querySelector('.connection-loading')).toBeNull();
    expect(root.querySelector('.workspace')).not.toBeNull();
  });

  it('shows metadata and value loaders and removes them on completion or cancellation', async () => {
    const pendingMetadata = deferred<SecretMetadata>();
    const pendingValue = deferred<SecretValue>();
    api.describe.mockReturnValueOnce(pendingMetadata.promise);
    api.value.mockReturnValueOnce(pendingValue.promise);
    await session.connect(credentials);
    const selection = session.selectSecret(secret);
    expect(root.querySelector('#details')?.getAttribute('aria-busy')).toBe('true');
    expect(root.querySelector('#details .loading-status')?.textContent).toBe('Loading metadata…');
    const labels = () => [...root.querySelectorAll('#details .metadata dt')].map((node) => node.textContent);
    const loadingLabels = labels();
    expect(loadingLabels).toContain('KMS key');
    expect(loadingLabels).toContain('Rotation');
    pendingMetadata.resolve(metadata);
    await selection;
    expect(labels()).toEqual(loadingLabels);
    expect(root.querySelector('#details')?.getAttribute('aria-busy')).toBe('false');
    expect(root.querySelector('#details .spinner')).toBeNull();
    const visibility = () => root.querySelector<HTMLButtonElement>('#value-visibility')!;
    const actionSlots = () => [...visibility().parentElement!.children].map((node) => node.id || node.className);
    const hiddenSlots = actionSlots();
    visibility().focus();
    const value = session.revealValue();
    expect(root.querySelector('.value-section')?.getAttribute('aria-busy')).toBe('true');
    expect(root.querySelector('.value-placeholder .spinner')).not.toBeNull();
    expect(root.querySelector('.value-placeholder')?.textContent).toBe('Loading secret value…');
    expect(actionSlots()).toEqual(hiddenSlots);
    expect(visibility().textContent).toBe('Cancel');
    expect(document.activeElement).toBe(visibility());
    visibility().click();
    expect(root.querySelector('.value-section')?.getAttribute('aria-busy')).toBe('false');
    expect(root.querySelector('.value-section .spinner')).toBeNull();
    expect(visibility().textContent).toBe('Reveal value');
    pendingValue.resolve({ kind: 'text', text: 'must-not-appear', stages: [] });
    await value;
    expect(root.textContent).not.toContain('must-not-appear');
    await session.revealValue();
    expect(root.querySelector('.value-section .spinner')).toBeNull();
    expect(root.querySelector('.secret-value')?.textContent).toBe('synthetic-value');
    expect(actionSlots()).toEqual(hiddenSlots);
    expect(visibility().textContent).toBe('Hide value');
  });

  it('keeps partial folders usable and resumes automatic loading using Retry after a network failure', async () => {
    api.list.mockResolvedValueOnce({ secrets: [summary('dev/api/key')], nextToken: 'page-2' })
      .mockRejectedValueOnce(new TypeError('private network detail'))
      .mockResolvedValueOnce({ secrets: [summary('dev/api/token')] });
    await session.connect(credentials);
    expect(root.querySelector('#list-loading .spinner')).toBeNull();
    expect(root.querySelector('#list-notice [role="alert"]')?.textContent).toContain('Could not connect to AWS');
    expect(root.textContent).not.toContain('private network detail');
    expect(root.querySelector('#secret-count')?.textContent).toBe('1+');
    expand('dev/');
    [...root.querySelectorAll<HTMLButtonElement>('button')].find((node) => node.textContent === 'Retry')!.click();
    await vi.waitFor(() => expect(session.state.listLoading).toBe(false));
    expect(api.list.mock.calls.map((call) => call[1])).toEqual([undefined, 'page-2', 'page-2']);
    expect(isExpanded('dev/')).toBe(true);
    expect(root.querySelectorAll('.secret-row')).toHaveLength(2);
    expect(root.querySelector('#list-notice [role="alert"]')).toBeNull();
    expect(root.querySelector('#secret-count')?.textContent).toBe('2');
  });

  it('shows details only while a secret is selected in either view', async () => {
    await session.connect(credentials);
    const details = () => root.querySelector<HTMLElement>('#details')!;
    expect(details().hidden).toBe(true);
    viewButton('List').click();
    expect(details().hidden).toBe(true);
    await session.selectSecret(secret);
    expect(details().hidden).toBe(false);
    viewButton('Folders').click();
    expect(details().hidden).toBe(false);
    session.closeSecret();
    expect(details().hidden).toBe(true);
  });

  it('shows the match count separately from the total only while searching', async () => {
    api.list.mockResolvedValue({ secrets: [secret, summary('prod/token')] });
    await session.connect(credentials);
    const count = () => root.querySelector('#search-count')?.textContent;
    expect(count()).toBe('');
    searchFor('token');
    expect(count()).toBe('1 of 2');
    expect(root.querySelector('#secret-count')?.textContent).toBe('2');
    viewButton('List').click();
    expect(count()).toBe('1 of 2');
    searchFor('');
    expect(count()).toBe('');
  });

  it('uses two-digit days and three-letter months in the list, with access dates in UTC', async () => {
    api.list.mockResolvedValue({ secrets: [{
      ...secret,
      createdAt: new Date(2026, 0, 9),
      changedAt: new Date(2026, 8, 21),
      accessedAt: new Date('2026-10-04T00:00:00Z'),
    }] });
    await session.connect(credentials);
    viewButton('List').click();
    expect([...root.querySelectorAll('tbody .list-date')].map((node) => node.textContent)).toEqual([
      '09 Jan 2026', '21 Sep 2026', '04 Oct 2026',
    ]);
  });

  it('sorts the flat list by full name and each date, keeping never-accessed secrets last', async () => {
    const day = (n: number) => new Date(Date.UTC(2026, 0, n));
    vi.spyOn(Date, 'now').mockReturnValue(day(10).getTime());
    const a = 'dev/api/key', b = 'dev/web', c = 'prod/api/key';
    api.list.mockResolvedValue({ secrets: [
      { ...summary(a), createdAt: day(1), changedAt: day(6), accessedAt: day(9) },
      { ...summary(b), createdAt: day(3), changedAt: day(5) },
      { ...summary(c), createdAt: day(2), changedAt: day(4), accessedAt: day(7) },
    ] });
    await session.connect(credentials);
    expect(viewButton('Folders').getAttribute('aria-pressed')).toBe('true');
    viewButton('List').click();
    expect(viewButton('List').getAttribute('aria-pressed')).toBe('true');
    expect([...root.querySelectorAll('th')].map((th) => th.textContent?.trim())).toEqual(['Secret name', 'Created', 'Last changed', 'Last accessed']);
    expect(column('Last accessed').closest('th')?.getAttribute('aria-sort')).toBe('ascending');
    expect(listNames()).toEqual([c, a, b]);
    expect([...root.querySelectorAll('tbody td:last-child')].map((cell) => cell.textContent)).toEqual([
      '07 Jan 2026 (3 days ago)', '09 Jan 2026 (yesterday)', 'Never',
    ]);
    column('Last accessed').click();
    expect(column('Last accessed').closest('th')?.getAttribute('aria-sort')).toBe('descending');
    expect(listNames()).toEqual([a, c, b]);
    column('Secret name').click();
    expect(listNames()).toEqual([a, b, c]);
    column('Secret name').click();
    expect(listNames()).toEqual([c, b, a]);
    column('Created').click();
    expect(listNames()).toEqual([a, c, b]);
    column('Last changed').click();
    expect(listNames()).toEqual([c, b, a]);
    expect(session.state.secrets.map((item) => item.name)).toEqual([a, b, c]);
    expect(api.list).toHaveBeenCalledOnce();
    expect(api.describe).not.toHaveBeenCalled();
    expect(api.value).not.toHaveBeenCalled();
  });

  it('keeps search and sort across pages and retains selection and folder expansion across views', async () => {
    const page = deferred<{ secrets: SecretSummary[] }>();
    api.list.mockResolvedValueOnce({ secrets: [secret], nextToken: 'next' }).mockReturnValueOnce(page.promise);
    const loading = session.connect(credentials);
    await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    expand('dev/');
    viewButton('List').click();
    column('Secret name').click();
    column('Secret name').click();
    searchFor('example');
    const other = { ...summary('prod/example'), description: 'Billing <img src=x>' };
    page.resolve({ secrets: [other, summary('prod/other')] });
    await loading;
    expect(listNames()).toEqual([other.name, secret.name]);
    expect(root.querySelector('tbody')?.textContent).toContain(other.description);
    expect(root.querySelector('img')).toBeNull();
    searchFor('billing');
    expect(listNames()).toEqual([other.name]);
    searchFor('dev/example');
    root.querySelector<HTMLButtonElement>('tbody button[data-secret-arn]')!.click();
    await vi.waitFor(() => expect(session.state.selected?.metadataLoading).toBe(false));
    viewButton('Folders').click();
    expect(root.querySelector<HTMLInputElement>('#search')?.value).toBe('dev/example');
    expect(root.querySelector('.secret-title')?.textContent).toBe(secret.name);
    searchFor('');
    expect(isExpanded('dev/')).toBe(true);
    expect(isExpanded('prod/')).toBe(false);
    viewButton('List').click();
    expect(column('Secret name').closest('th')?.getAttribute('aria-sort')).toBe('descending');
    expect(api.describe).toHaveBeenCalledExactlyOnceWith(secret.arn, expect.any(AbortSignal));
    expect(api.value).not.toHaveBeenCalled();
  });

  it('starts with collapsed folders and retains root secrets alongside folders of the same name', async () => {
    api.list.mockResolvedValue({ secrets: ['prod/api/key', 'dev/payments/token', 'dev/api/key', 'dev', 'standalone'].map(summary) });
    await session.connect(credentials);
    const list = root.querySelector('#secret-list')!;
    expect([...list.children].map((node) => node.querySelector('.folder-name')?.textContent ?? node.querySelector('.secret-name')?.textContent)).toEqual(['dev', 'prod', 'dev', 'standalone']);
    expect(list.querySelectorAll('.folder-row[aria-expanded="true"]')).toHaveLength(0);
    expect(folder('dev/').querySelector('.folder-count')?.textContent).toBe('2');
    expect(folder('dev/').querySelectorAll('.folder-name')[1]?.textContent).toBe('api');
    expect(api.describe).not.toHaveBeenCalled();
    expect(api.value).not.toHaveBeenCalled();
  });

  it('opens nested folders without reading secrets and keeps them expanded while selecting a secret', async () => {
    const selected = summary('dev/api/key');
    api.list.mockResolvedValue({ secrets: [selected] });
    await session.connect(credentials);
    expand('dev/');
    expand('dev/api/');
    expect(api.describe).not.toHaveBeenCalled();
    expect(api.value).not.toHaveBeenCalled();
    const row = root.querySelector<HTMLButtonElement>('.secret-row')!;
    expect(row.querySelector('.secret-name')?.textContent).toBe('key');
    expect(row.getAttribute('aria-label')).toBe('Open secret dev/api/key');
    row.focus();
    row.click();
    await vi.waitFor(() => expect(session.state.selected?.metadataLoading).toBe(false));
    expect(api.describe).toHaveBeenCalledWith(selected.arn, expect.any(AbortSignal));
    expect(root.querySelector('.secret-title')?.textContent).toBe(selected.name);
    expect(isExpanded('dev/')).toBe(true);
    expect(isExpanded('dev/api/')).toBe(true);
    expect(document.activeElement?.getAttribute('data-secret-arn')).toBe(selected.arn);
    expect(root.querySelector('.secret-row.selected')?.getAttribute('aria-pressed')).toBe('true');
    expect(api.value).not.toHaveBeenCalled();
  });

  it('searches full paths and descriptions, reveals matching branches and restores the previous expansion state', async () => {
    api.list.mockResolvedValue({ secrets: [summary('dev/api/key'), { ...summary('prod/payments/token'), description: 'Billing integration' }] });
    await session.connect(credentials);
    expand('dev/');
    searchFor('billing');
    expect(root.querySelectorAll('.secret-row')).toHaveLength(1);
    expect(isExpanded('prod/')).toBe(true);
    expect(isExpanded('prod/payments/')).toBe(true);
    searchFor('dev/api');
    expect(root.querySelectorAll('.secret-row')).toHaveLength(1);
    expect(isExpanded('dev/api/')).toBe(true);
    searchFor('');
    expect(isExpanded('dev/')).toBe(true);
    expect(isExpanded('dev/api/')).toBe(false);
    expect(isExpanded('prod/')).toBe(false);
    searchFor('missing');
    expect(root.querySelectorAll('.secret-row')).toHaveLength(0);
    expect(root.querySelector('.list-empty')).not.toBeNull();
    expect(api.describe).not.toHaveBeenCalled();
    expect(api.value).not.toHaveBeenCalled();
  });

  it('merges paginated secrets into existing folders and keeps their expansion during loading and refresh', async () => {
    const page = deferred<{ secrets: SecretSummary[] }>();
    api.list.mockResolvedValueOnce({ secrets: [summary('dev/api/key')], nextToken: 'page-2' }).mockReturnValueOnce(page.promise).mockResolvedValue({ secrets: [summary('dev/api/key')] });
    const loading = session.connect(credentials);
    await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    expand('dev/');
    expand('dev/api/');
    expect(isExpanded('dev/api/')).toBe(true);
    expect(root.querySelector('#list-loading .spinner')).not.toBeNull();
    expect(root.querySelector('#load-more')).toBeNull();
    expect(root.querySelector('#secret-count')?.textContent).toBe('1+');
    page.resolve({ secrets: [summary('dev/api/token'), summary('prod/api/key')] });
    await loading;
    expect(folder('dev/').querySelector('.folder-count')?.textContent).toBe('2');
    expect(folder('dev/api/').querySelector('.folder-count')?.textContent).toBe('2');
    expect(isExpanded('dev/api/')).toBe(true);
    expect(isExpanded('prod/')).toBe(false);
    expect(root.querySelectorAll('.secret-row')).toHaveLength(3);
    expect(root.querySelector('#list-loading .spinner')).toBeNull();
    expect(root.querySelector('#secret-count')?.textContent).toBe('3');
    await session.refresh();
    expect(isExpanded('dev/api/')).toBe(true);
    expect(folder('dev/').querySelector('.folder-count')?.textContent).toBe('1');
  });

  it('clears folder expansion and search when changing region or reconnecting', async () => {
    await session.connect(credentials);
    expand('dev/');
    searchFor('example');
    await session.changeRegion('us-east-1');
    expect(isExpanded('dev/')).toBe(false);
    expect(root.querySelector<HTMLInputElement>('#search')!.value).toBe('');
    expand('dev/');
    session.disconnect();
    await session.connect(credentials);
    expect(isExpanded('dev/')).toBe(false);
  });

  it('renders folder names as text and preserves leading, repeated and trailing slashes', async () => {
    const payload = '<img src=x onerror=alert(1)>';
    const names = [`${payload}/key`, 'key', '/key', 'dev/key', 'dev//key', 'dev/'];
    api.list.mockResolvedValue({ secrets: names.map(summary) });
    await session.connect(credentials);
    expect(root.querySelector('img')).toBeNull();
    expect(folder(`${payload}/`).querySelector('.folder-name')?.textContent).toBe(payload);
    expect(root.querySelectorAll('.secret-row')).toHaveLength(names.length);
    expect([...root.querySelectorAll<HTMLElement>('.secret-row')].map((node) => node.dataset.secretArn).sort()).toEqual(names.map((name) => summary(name).arn).sort());
    expect(folder('/').querySelector('.folder-name')?.textContent).toBe('/');
    expect(folder('dev//').querySelector('.folder-name')?.textContent).toBe('/');
    expect(folder('dev/').querySelector(':scope > .folder-children > .secret-row .secret-name')?.textContent).toBe('/');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('opens folder actions independently and restores focus after Escape or Cancel', async () => {
    await session.connect(credentials);
    await session.selectSecret(secret);
    session.setWriteEnabled(true);
    const trigger = folderMenu('dev/')!;
    const menu = document.getElementById(trigger.getAttribute('aria-controls')!)!;
    expect(menu.hidden).toBe(true);

    trigger.click();
    expect(menu.hidden).toBe(false);
    expect(isExpanded('dev/')).toBe(false);
    expect(document.activeElement).toBe(folderAction('dev/', 'rename'));
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(trigger);
    expect(session.state.selected?.summary.arn).toBe(secret.arn);

    trigger.click();
    folderAction('dev/', 'rename')!.click();
    expect(menu.hidden).toBe(true);
    root.querySelector<HTMLButtonElement>('dialog[open] #editor-cancel')!.click();
    expect(document.activeElement).toBe(folderMenu('dev/'));
    expect(isExpanded('dev/')).toBe(false);
    expect(api.copySecret).not.toHaveBeenCalled();
  });

  it('requires write mode and confirms deletion of all descendants despite a search filter', async () => {
    const first = summary('staging/app1/key');
    const second = summary('staging/app1/sub/token');
    api.list.mockResolvedValue({ secrets: [first, second, summary('staging/app10/key')] });
    await session.connect(credentials);
    searchFor(first.name);
    expect(root.querySelectorAll('.secret-row')).toHaveLength(1);
    expect(folderMenu('staging/app1/')).toBeNull();

    root.querySelector<HTMLInputElement>('#write-mode')!.click();
    folderMenu('staging/app1/')!.click();
    folderAction('staging/app1/', 'delete')!.click();
    const dialog = root.querySelector<HTMLDialogElement>('dialog[open]')!;
    expect(dialog.querySelector('h2')?.textContent).toBe('Schedule folder deletion');
    expect(dialog.querySelector('#editor-description')?.textContent).toContain('staging/app1/');
    expect(dialog.querySelector('#editor-description')?.textContent).toContain('2 secrets');
    expect(dialog.querySelector<HTMLInputElement>('#recovery-days')?.value).toBe('7');
    expect(api.scheduleDeletion).not.toHaveBeenCalled();

    dialog.querySelector('form')!.requestSubmit();
    await vi.waitFor(() => expect(dialog.open).toBe(false));
    expect(api.scheduleDeletion.mock.calls.map(([arn, days]) => [arn, days]).sort()).toEqual([[first.arn, 7], [second.arn, 7]]);
    expect(session.state.secrets.map(({ name }) => name)).toEqual(['staging/app10/key']);
  });

  it('renames from the folder dialog with the selected destination and recovery window', async () => {
    const source = summary('staging/app1/sub/token');
    const renamed = summary('staging/app2/sub/token');
    api.list.mockResolvedValue({ secrets: [source] });
    api.copySecret.mockResolvedValue({ secret: renamed, sourceVersionId: 'current-version-id' });
    await session.connect(credentials);
    expand('staging/');
    expand('staging/app1/');
    session.setWriteEnabled(true);
    folderMenu('staging/app1/')!.click();
    folderAction('staging/app1/', 'rename')!.click();
    const dialog = root.querySelector<HTMLDialogElement>('dialog[open]')!;
    expect(dialog.querySelector('h2')?.textContent).toBe('Rename folder');
    const destination = dialog.querySelector<HTMLInputElement>('#destination-name')!;
    expect(destination.value).toBe('staging/app1/');
    destination.value = 'staging/app2/';
    dialog.querySelector<HTMLInputElement>('#recovery-days')!.value = '21';
    expect(api.copySecret).not.toHaveBeenCalled();

    dialog.querySelector('form')!.requestSubmit();
    await vi.waitFor(() => expect(dialog.open).toBe(false));
    expect(api.copySecret).toHaveBeenCalledExactlyOnceWith(source.arn, renamed.name, expect.any(String), expect.any(AbortSignal));
    expect(api.scheduleDeletion).toHaveBeenCalledExactlyOnceWith(source.arn, 21, expect.any(AbortSignal));
    expect(session.state.secrets).toEqual([renamed]);
  });

  it('clones the entire folder after the full list loads, even when search hides some secrets', async () => {
    const first = summary('staging/app1/key');
    const second = summary('staging/app1/sub/token');
    const nextPage = deferred<{ secrets: SecretSummary[] }>();
    api.list.mockResolvedValueOnce({ secrets: [first], nextToken: 'more' }).mockReturnValueOnce(nextPage.promise);
    const connect = session.connect(credentials);
    await vi.waitFor(() => expect(session.state.secrets).toEqual([first]));
    searchFor('app1/key');
    expect(folderMenu('staging/app1/')).toBeNull();
    session.setWriteEnabled(true);
    expect(folderMenu('staging/app1/')?.disabled).toBe(true);
    nextPage.resolve({ secrets: [second] });
    await connect;
    expect(root.querySelectorAll('.secret-row')).toHaveLength(1);

    folderMenu('staging/app1/')!.click();
    folderAction('staging/app1/', 'clone')!.click();
    const dialog = root.querySelector<HTMLDialogElement>('dialog[open]')!;
    expect(dialog.querySelector('h2')?.textContent).toBe('Clone folder');
    expect(dialog.querySelector('#editor-description')?.textContent).toContain('2 secrets');
    expect(dialog.querySelector<HTMLInputElement>('#recovery-days')?.disabled).toBe(true);
    expect(api.copySecret).not.toHaveBeenCalled();
    dialog.querySelector<HTMLInputElement>('#destination-name')!.value = 'staging/app2';
    dialog.querySelector('form')!.requestSubmit();
    await vi.waitFor(() => expect(dialog.open).toBe(false));
    expect(api.copySecret.mock.calls.map(([arn, name]) => [arn, name])).toEqual([
      [first.arn, 'staging/app2/key'], [second.arn, 'staging/app2/sub/token'],
    ]);
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    expect(session.state.secrets.map(({ name }) => name)).toEqual([
      first.name, second.name, 'staging/app2/key', 'staging/app2/sub/token',
    ]);
  });
});
