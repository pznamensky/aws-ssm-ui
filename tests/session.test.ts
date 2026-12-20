import { afterEach, describe, expect, it, vi } from 'vitest';
import { Session } from '../src/session';
import type { Identity, SecretMetadata, SecretSummary, SecretValue } from '../src/types';
import { accessKeys, apiFixture, credentials, deferred, metadata, secret } from './helpers';

afterEach(() => vi.useRealTimers());

describe('session boundaries', () => {
  it('checks identity and lists metadata without reading any value or exposing credentials', async () => {
    const api = apiFixture();
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    await session.selectSecret(secret);
    expect(api.identity).toHaveBeenCalledOnce();
    expect(api.list).toHaveBeenCalledOnce();
    expect(api.value).not.toHaveBeenCalled();
    expect(JSON.stringify(session.state)).not.toContain(credentials.secretAccessKey);
    expect(JSON.stringify(session.state)).not.toContain(credentials.sessionToken);
    await session.revealValue();
    expect(session.state.selected?.value?.text).toBe('synthetic-value');
    session.hideValue();
    expect(session.state.selected?.value).toBeUndefined();
    session.disconnect();
    expect(session.state.identity).toBeUndefined();
    expect(session.state.secrets).toEqual([]);
    expect(session.state.selected).toBeUndefined();
    expect(api.destroy).toHaveBeenCalled();
  });

  it('ignores an identity response that arrives after logout', async () => {
    const pending = deferred<Identity>();
    const api = apiFixture();
    api.identity.mockReturnValue(pending.promise);
    const session = new Session(() => api, 'eu-west-1');
    const connection = session.connect(credentials);
    const signal = api.identity.mock.calls[0][0];
    session.disconnect();
    pending.resolve({ account: '123456789012', arn: 'fixture', name: 'fixture' });
    await connection;
    expect(signal.aborted).toBe(true);
    expect(session.state.status).toBe('disconnected');
    expect(api.list).not.toHaveBeenCalled();
  });

  it.each(['close', 'hide', 'logout', 'region', 'reconnect'] as const)('drops late secret values after %s', async (action) => {
    const pending = deferred<SecretValue>();
    const api = apiFixture();
    api.value.mockReturnValue(pending.promise);
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    await session.selectSecret(secret);
    const request = session.revealValue();
    const signal = api.value.mock.calls[0][1];
    if (action === 'close') session.closeSecret();
    if (action === 'hide') session.hideValue();
    if (action === 'logout') session.disconnect();
    if (action === 'region') await session.changeRegion('us-east-1');
    if (action === 'reconnect') await session.connect(credentials);
    pending.resolve({ text: 'must-not-reappear', kind: 'text', stages: [] });
    await request;
    expect(signal.aborted).toBe(true);
    expect(JSON.stringify(session.state)).not.toContain('must-not-reappear');
    expect(session.state.selected?.valueLoading).not.toBe(true);
    session.disconnect();
  });

  it('does not let an old value overwrite a newly selected secret', async () => {
    const pending = deferred<SecretValue>();
    const api = apiFixture();
    api.value.mockReturnValueOnce(pending.promise);
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    await session.selectSecret(secret);
    const request = session.revealValue();
    await session.selectSecret({ ...secret, arn: secret.arn + 'Other', name: 'other' });
    await session.revealValue();
    pending.resolve({ text: 'old-secret', kind: 'text', stages: [] });
    await request;
    expect(session.state.selected?.value?.text).toBe('synthetic-value');
    session.disconnect();
  });

  it('cancels metadata for the previous selection and keeps current metadata loading when hiding a value', async () => {
    const oldMetadata = deferred<SecretMetadata>();
    const newMetadata = deferred<SecretMetadata>();
    const api = apiFixture();
    api.describe.mockReturnValueOnce(oldMetadata.promise).mockReturnValueOnce(newMetadata.promise);
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    const previous = session.selectSecret(secret);
    const other = { ...secret, arn: 'another', name: 'other' };
    const current = session.selectSecret(other);
    session.hideValue();

    expect(api.describe.mock.calls[0][1].aborted).toBe(true);
    expect(api.describe.mock.calls[1][1].aborted).toBe(false);
    oldMetadata.resolve(metadata);
    await previous;
    expect(session.state.selected?.metadata).toBeUndefined();
    expect(session.state.selected?.metadataLoading).toBe(true);

    newMetadata.resolve({ ...metadata, ...other });
    await current;
    expect(session.state.selected?.metadata?.arn).toBe(other.arn);
    expect(session.state.selected?.metadataLoading).toBe(false);
    session.disconnect();
  });

  it('expires known credentials and clears secrets even without a new AWS request', async () => {
    vi.useFakeTimers();
    const session = new Session(() => apiFixture(), 'eu-west-1');
    await session.connect({ ...credentials, expiration: new Date(Date.now() + 1000) });
    await session.selectSecret(secret);
    await session.revealValue();
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.state.status).toBe('disconnected');
    expect(session.state.selected).toBeUndefined();
    expect(session.state.notice).toContain('expired');
  });

  it('clears the session on an AWS expired-token error', async () => {
    const api = apiFixture();
    api.value.mockRejectedValue(Object.assign(new Error('sensitive AWS message'), { name: 'ExpiredTokenException' }));
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    await session.selectSecret(secret);
    await session.revealValue();
    expect(session.state.status).toBe('disconnected');
    expect(session.state.selected).toBeUndefined();
    expect(session.state.notice).toBe('Your AWS credentials have expired. Enter fresh credentials to reconnect.');
  });

  it('ignores credential errors from cancelled requests after selecting another secret', async () => {
    const details = deferred<SecretMetadata>();
    const value = deferred<SecretValue>();
    const api = apiFixture();
    api.describe.mockReturnValueOnce(details.promise);
    api.value.mockReturnValueOnce(value.promise);
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    const selection = session.selectSecret(secret);
    const reveal = session.revealValue();
    const other = { ...secret, arn: 'other', name: 'other' };
    await session.selectSecret(other);
    details.reject({ name: 'ExpiredTokenException' });
    value.reject({ name: 'UnrecognizedClientException' });
    await Promise.all([selection, reveal]);

    expect(session.state.status).toBe('connected');
    expect(session.state.selected?.summary).toEqual(other);
    session.disconnect();
  });

  it('shows a generic reconnection message when AWS rejects an IAM access key', async () => {
    const api = apiFixture();
    api.identity.mockRejectedValue(Object.assign(new Error('sensitive AWS message'), { name: 'InvalidClientTokenId' }));
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(accessKeys);
    expect(session.state.status).toBe('disconnected');
    expect(session.state.notice).toBe('AWS rejected the credentials. Check them and reconnect.');
    expect(api.list).not.toHaveBeenCalled();
    expect(api.destroy).toHaveBeenCalled();
  });

  it('handles AccessDenied without exposing the AWS error body or ending the session', async () => {
    const api = apiFixture();
    api.value.mockRejectedValue(Object.assign(new Error(credentials.secretAccessKey), { name: 'AccessDeniedException' }));
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    await session.selectSecret(secret);
    await session.revealValue();
    expect(session.state.status).toBe('connected');
    expect(session.state.selected?.valueError).toContain('does not have permission');
    expect(JSON.stringify(session.state)).not.toContain(credentials.secretAccessKey);
    session.disconnect();
  });

  it('reveals only the selected secret when enabled during metadata loading', async () => {
    const pending = deferred<SecretMetadata>();
    const api = apiFixture();
    api.describe.mockReturnValueOnce(pending.promise);
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    expect(session.state.autoReveal).toBe(false);
    expect(api.value).not.toHaveBeenCalled();

    const selection = session.selectSecret(secret);
    const enable = session.setAutoReveal(true);
    expect(api.value).not.toHaveBeenCalled();
    pending.resolve(metadata);
    await Promise.all([selection, enable]);

    expect(session.state.autoReveal).toBe(true);
    expect(api.value).toHaveBeenCalledExactlyOnceWith(secret.arn, expect.any(AbortSignal));
    expect(session.state.selected?.value?.text).toBe('synthetic-value');
    session.disconnect();
  });

  it.each(['disable auto-reveal', 'select another secret', 'leave the tab'] as const)('drops a late automatic value after you %s', async (action) => {
    const pending = deferred<SecretValue>();
    const api = apiFixture();
    api.value.mockReturnValueOnce(pending.promise);
    const session = new Session(() => api, 'eu-west-1', true);
    await session.connect(credentials);
    const selection = session.selectSecret(secret);
    await vi.waitFor(() => expect(api.value).toHaveBeenCalledOnce());
    const signal = api.value.mock.calls[0][1];
    const other = { ...secret, arn: 'another', name: 'other' };

    if (action === 'disable auto-reveal') await session.setAutoReveal(false);
    if (action === 'select another secret') await session.selectSecret(other);
    if (action === 'leave the tab') session.setTabVisible(false);
    expect(signal.aborted).toBe(true);
    pending.resolve({ text: 'must-not-reappear', kind: 'text', stages: [] });
    await selection;
    if (action === 'leave the tab') session.setTabVisible(true);

    expect(session.state.selected?.valueLoading).toBe(false);
    if (action === 'select another secret') {
      expect(api.value).toHaveBeenLastCalledWith(other.arn, expect.any(AbortSignal));
      expect(session.state.selected?.value?.text).toBe('synthetic-value');
    } else {
      expect(api.value).toHaveBeenCalledOnce();
      expect(session.state.selected?.value).toBeUndefined();
    }
    session.disconnect();
  });

  it.each(['hide the value', 'leave and return to the tab'] as const)('does not start an automatic value read if you %s while metadata loads', async (action) => {
    const pending = deferred<SecretMetadata>();
    const api = apiFixture();
    api.describe.mockReturnValueOnce(pending.promise);
    const session = new Session(() => api, 'eu-west-1', true);
    await session.connect(credentials);
    const selection = session.selectSecret(secret);

    if (action === 'hide the value') session.hideValue();
    else {
      session.setTabVisible(false);
      session.setTabVisible(true);
    }
    pending.resolve(metadata);
    await selection;

    expect(session.state.autoReveal).toBe(true);
    expect(session.state.selected?.metadata).toEqual(metadata);
    expect(api.value).not.toHaveBeenCalled();
    await session.selectSecret(secret);
    expect(session.state.selected?.value?.text).toBe('synthetic-value');
    session.disconnect();
  });

  it('keeps automatic value reads independent of metadata permissions and skips known deletions', async () => {
    const api = apiFixture();
    api.describe.mockRejectedValueOnce({ name: 'AccessDeniedException' });
    const deleted = { ...secret, arn: 'deleted', name: 'deleted' };
    api.describe.mockResolvedValueOnce({ ...metadata, ...deleted, deletedAt: new Date() });
    const session = new Session(() => api, 'eu-west-1', true);
    await session.connect(credentials);

    await session.selectSecret(secret);
    expect(session.state.selected?.metadataError).toContain('does not have permission');
    expect(session.state.selected?.value?.text).toBe('synthetic-value');
    await session.selectSecret(deleted);
    expect(session.state.selected?.value).toBeUndefined();
    expect(api.value).toHaveBeenCalledExactlyOnceWith(secret.arn, expect.any(AbortSignal));
    session.disconnect();
  });

  it('applies an auto-reveal preference change when credentials expire before the update', async () => {
    vi.useFakeTimers();
    const expiration = new Date(Date.now() + 1000);
    const api = apiFixture();
    const session = new Session(() => api, 'eu-west-1', true);
    await session.connect({ ...credentials, expiration });
    await session.selectSecret(secret);

    vi.setSystemTime(expiration);
    await session.setAutoReveal(false);
    expect(session.state.status).toBe('disconnected');
    expect(session.state.autoReveal).toBe(false);
    await session.connect(credentials);
    await session.selectSecret(secret);
    expect(api.value).toHaveBeenCalledOnce();
    expect(session.state.selected?.value).toBeUndefined();
    session.disconnect();
  });

  it('deduplicates pages and clears them on region change', async () => {
    const api = apiFixture();
    api.list.mockResolvedValueOnce({ secrets: [secret], nextToken: 'page-2' }).mockResolvedValueOnce({ secrets: [secret, { ...secret, name: 'another', arn: 'another' }] });
    const factory = vi.fn(() => api);
    const session = new Session(factory, 'eu-west-1');
    await session.connect(credentials);
    expect(api.list.mock.calls[1][1]).toBe('page-2');
    expect(session.state.secrets).toHaveLength(2);
    expect(session.state.listLoading).toBe(false);
    expect(session.state.nextToken).toBeUndefined();
    await session.changeRegion('us-east-1');
    expect(factory.mock.calls).toHaveLength(2);
    expect(session.state.region).toBe('us-east-1');
    expect(session.state.secrets).toHaveLength(1);
    session.disconnect();
  });

  it('automatically follows every page, including empty pages, and keeps loading until the last response', async () => {
    const finalPage = deferred<{ secrets: SecretSummary[] }>();
    const api = apiFixture();
    api.list.mockResolvedValueOnce({ secrets: [secret], nextToken: 'empty-page' })
      .mockResolvedValueOnce({ secrets: [], nextToken: 'last-page' })
      .mockReturnValueOnce(finalPage.promise);
    const session = new Session(() => api, 'eu-west-1');
    const connection = session.connect(credentials);
    await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(3));
    expect(api.list.mock.calls.map((call) => call[1])).toEqual([undefined, 'empty-page', 'last-page']);
    expect(session.state.listLoading).toBe(true);
    expect(session.state.secrets).toEqual([secret]);
    finalPage.resolve({ secrets: [secret, { ...secret, arn: 'another', name: 'another' }] });
    await connection;
    expect(session.state.listLoading).toBe(false);
    expect(session.state.nextToken).toBeUndefined();
    expect(session.state.secrets.map((item) => item.name)).toEqual(['another', secret.name]);
    expect(api.describe).not.toHaveBeenCalled();
    expect(api.value).not.toHaveBeenCalled();
    session.disconnect();
  });

  it('retains a partial list on failure and retries the failed page before finishing the remaining pages', async () => {
    const api = apiFixture();
    api.list.mockResolvedValueOnce({ secrets: [secret], nextToken: 'page-2' })
      .mockRejectedValueOnce(new TypeError('sensitive AWS message'))
      .mockResolvedValueOnce({ secrets: [{ ...secret, arn: 'second', name: 'second' }], nextToken: 'page-3' })
      .mockResolvedValueOnce({ secrets: [{ ...secret, arn: 'third', name: 'third' }] });
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    expect(session.state.secrets).toEqual([secret]);
    expect(session.state.listLoading).toBe(false);
    expect(session.state.listError).toContain('Could not connect to AWS');
    expect(session.state.listError).not.toContain('sensitive AWS message');
    await session.retryList();
    expect(api.list.mock.calls.map((call) => call[1])).toEqual([undefined, 'page-2', 'page-2', 'page-3']);
    expect(session.state.secrets).toHaveLength(3);
    expect(session.state.listError).toBeUndefined();
    expect(session.state.listLoading).toBe(false);
    session.disconnect();
  });

  it.each([new TypeError('network failure'), new DOMException('', 'AbortError')])('can retry a failure on the first page (%s)', async (error) => {
    const api = apiFixture();
    api.list.mockRejectedValueOnce(error);
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    expect(session.state.listError).toBeDefined();
    expect(session.state.secrets).toEqual([]);
    await session.retryList();
    expect(api.list.mock.calls.map((call) => call[1])).toEqual([undefined, undefined]);
    expect(session.state.secrets).toEqual([secret]);
    expect(session.state.listError).toBeUndefined();
    session.disconnect();
  });

  it.each(['logout', 'region', 'reconnect'] as const)('stops automatic pagination and ignores late pages after %s', async (action) => {
    const pending = deferred<{ secrets: SecretSummary[]; nextToken?: string }>();
    const api = apiFixture();
    api.list.mockResolvedValueOnce({ secrets: [secret], nextToken: 'page-2' }).mockReturnValueOnce(pending.promise);
    const session = new Session(() => api, 'eu-west-1');
    const connection = session.connect(credentials);
    await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    const signal = api.list.mock.calls[1][0];
    if (action === 'logout') session.disconnect();
    if (action === 'region') await session.changeRegion('us-east-1');
    if (action === 'reconnect') await session.connect(credentials);
    const calls = api.list.mock.calls.length;
    pending.resolve({ secrets: [{ ...secret, name: 'old-session-only', arn: 'old' }], nextToken: 'must-not-fetch' });
    await connection;
    expect(signal.aborted).toBe(true);
    expect(api.list).toHaveBeenCalledTimes(calls);
    expect(JSON.stringify(session.state)).not.toContain('old-session-only');
    expect(session.state.listLoading).toBe(false);
    session.disconnect();
  });

  it('clears a partial list and stops pagination when credentials expire during a pending page', async () => {
    vi.useFakeTimers();
    const pending = deferred<{ secrets: SecretSummary[]; nextToken?: string }>();
    const api = apiFixture();
    api.list.mockResolvedValueOnce({ secrets: [secret], nextToken: 'page-2' }).mockReturnValueOnce(pending.promise);
    const session = new Session(() => api, 'eu-west-1');
    const connection = session.connect({ ...credentials, expiration: new Date(Date.now() + 1000) });
    await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.state.status).toBe('disconnected');
    expect(session.state.secrets).toEqual([]);
    pending.resolve({ secrets: [secret], nextToken: 'must-not-fetch' });
    await connection;
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(session.state.secrets).toEqual([]);
    expect(session.state.listLoading).toBe(false);
  });

  it('stops a stale pagination sequence when a newer refresh completes', async () => {
    const pending = deferred<{ secrets: SecretSummary[]; nextToken?: string }>();
    const api = apiFixture();
    api.list.mockResolvedValueOnce({ secrets: [secret], nextToken: 'page-2' }).mockReturnValueOnce(pending.promise);
    const session = new Session(() => api, 'eu-west-1');
    const connection = session.connect(credentials);
    await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    await session.refresh();
    expect(api.list.mock.calls[1][0].aborted).toBe(true);
    pending.resolve({ secrets: [{ ...secret, name: 'old-list-only' }], nextToken: 'must-not-fetch' });
    await connection;
    expect(api.list).toHaveBeenCalledTimes(3);
    expect(session.state.secrets).toEqual([secret]);
    expect(session.state.listLoading).toBe(false);
    session.disconnect();
  });

  it('stops if AWS repeats a pagination token instead of requesting pages forever', async () => {
    const api = apiFixture();
    api.list.mockResolvedValue({ secrets: [secret], nextToken: 'repeated' });
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(session.state.secrets).toEqual([secret]);
    expect(session.state.listLoading).toBe(false);
    expect(session.state.listError).toBeDefined();
    session.disconnect();
  });

  it('ignores a stale list response from an old region', async () => {
    const api = apiFixture();
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    const pending = deferred<{ secrets: typeof secret[] }>();
    api.list.mockReturnValueOnce(pending.promise);
    const refresh = session.refresh();
    await session.changeRegion('us-east-1');
    pending.resolve({ secrets: [{ ...secret, name: 'old-region-only' }] });
    await refresh;
    expect(session.state.region).toBe('us-east-1');
    expect(session.state.secrets[0].name).toBe(secret.name);
    session.disconnect();
  });
});

describe('write mode', () => {
  const value = { kind: 'text', text: 'fixture-draft' } as const;
  const input = { name: ' dev/new ', description: 'Fixture metadata', value };

  it('requires write mode for each mutation and supports switching back to read-only', async () => {
    const api = apiFixture();
    const session = new Session(() => api, 'eu-west-1');
    session.setWriteEnabled(true);
    expect(session.state.writeEnabled).toBe(false);
    await session.connect(credentials);
    await session.selectSecret(secret);
    expect(await session.createSecret(input)).toBe(false);
    expect(await session.updateSecret(value)).toBe(false);
    expect(await session.deleteSecret(30)).toBe(false);
    expect(api.create).not.toHaveBeenCalled();
    expect(api.update).not.toHaveBeenCalled();
    expect(api.scheduleDeletion).not.toHaveBeenCalled();

    session.setWriteEnabled(true);
    await session.refresh();
    expect(await session.createSecret(input)).toBe(true);
    expect(api.create).toHaveBeenCalledWith({ ...input, name: 'dev/new', requestToken: expect.any(String) }, expect.any(AbortSignal));
    expect(session.state.secrets.map(({ name }) => name)).toEqual(['dev/example', 'dev/new']);

    await session.selectSecret(secret);
    await session.revealValue();
    expect(await session.updateSecret(value)).toBe(true);
    expect(api.update).toHaveBeenCalledWith(secret.arn, value, expect.any(String), expect.any(AbortSignal));
    expect(session.state.selected?.value).toBeUndefined();
    expect(JSON.stringify(session.state)).not.toContain(value.text);

    session.setWriteEnabled(false);
    expect(await session.deleteSecret(30)).toBe(false);
    session.setWriteEnabled(true);
    expect(await session.deleteSecret(30)).toBe(true);
    expect(api.scheduleDeletion).toHaveBeenCalledWith(secret.arn, 30, expect.any(AbortSignal));
    expect(session.state.selected).toBeUndefined();
    expect(session.state.secrets.map(({ name }) => name)).toEqual(['dev/new']);
    expect(session.state.mutationNotice).toContain('30 days');
    session.disconnect();
  });

  it('rejects invalid recovery windows before requesting deletion', async () => {
    const api = apiFixture();
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);
    await session.selectSecret(secret);

    for (const recoveryDays of [0, 6, 31, 7.5, NaN]) {
      expect(await session.deleteSecret(recoveryDays)).toBe(false);
      expect(session.state.mutationError).toContain('7 to 30 days');
    }
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    expect(session.state.selected?.summary).toEqual(secret);
    session.disconnect();
  });

  it('checks the secret again before deletion and skips replicas and unreadable metadata', async () => {
    const api = apiFixture();
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);
    await session.selectSecret(secret);

    api.describe.mockResolvedValueOnce({ ...metadata, primaryRegion: 'us-east-1' })
      .mockRejectedValueOnce({ name: 'AccessDeniedException' });
    expect(await session.deleteSecret(7)).toBe(false);
    expect(session.state.mutationError).toContain('replica');
    expect(await session.deleteSecret(7)).toBe(false);
    expect(session.state.mutationError).toContain('permission');
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    expect(api.value).not.toHaveBeenCalled();
    expect(session.state.selected?.summary).toEqual(secret);
    session.disconnect();
  });

  it('stops deletion if the region changes during the metadata check', async () => {
    const api = apiFixture();
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);
    await session.selectSecret(secret);

    const check = deferred<SecretMetadata>();
    api.describe.mockReturnValueOnce(check.promise);
    const deletion = session.deleteSecret(7);
    await session.changeRegion('us-east-1');
    check.resolve(metadata);

    expect(await deletion).toBe(false);
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    expect(session.state.writeEnabled).toBe(false);
    expect(session.state.mutationNotice).toBeUndefined();
    session.disconnect();
  });

  it('blocks invalid names, empty values, oversized UTF-8 values, and malformed Base64', async () => {
    const api = apiFixture();
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);
    await session.selectSecret(secret);

    expect(await session.createSecret({ ...input, name: 'invalid secret name' })).toBe(false);
    expect(session.state.mutationError).toContain('name');
    expect(await session.updateSecret({ kind: 'text', text: '' })).toBe(false);
    expect(session.state.mutationError).toBe('Enter a secret value.');
    expect(await session.updateSecret({ kind: 'text', text: 'é'.repeat(32_769) })).toBe(false);
    expect(session.state.mutationError).toContain('65,536 bytes');
    expect(await session.updateSecret({ kind: 'binary', text: '%%%invalid' })).toBe(false);
    expect(session.state.mutationError).toContain('Base64');
    expect(api.create).not.toHaveBeenCalled();
    expect(api.update).not.toHaveBeenCalled();
    session.disconnect();
  });

  it('serializes writes and allows a failed request to be retried with the same token', async () => {
    const pending = deferred<void>();
    const api = apiFixture();
    api.update.mockReturnValueOnce(pending.promise);
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);
    await session.selectSecret(secret);
    const token = crypto.randomUUID();
    const update = session.updateSecret(value, token);
    expect(session.state.mutationLoading).toBe(true);
    expect(await session.updateSecret(value)).toBe(false);
    expect(await session.deleteSecret(7)).toBe(false);
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    pending.reject(new TypeError(value.text));
    expect(await update).toBe(false);
    expect(session.state.mutationLoading).toBe(false);
    expect(session.state.mutationError).toContain('Could not connect to AWS');
    expect(JSON.stringify(session.state)).not.toContain(value.text);

    expect(await session.updateSecret(value, token)).toBe(true);
    expect(api.update.mock.calls.map((call) => call[2])).toEqual([token, token]);
    expect(session.state.mutationError).toBeUndefined();
    session.disconnect();
  });

  it.each(['disconnect', 'reconnect', 'region', 'expiry'] as const)('resets the mode and discards a late write after %s', async (action) => {
    const pending = deferred<SecretSummary>();
    const api = apiFixture();
    api.create.mockReturnValueOnce(pending.promise);
    const session = new Session(() => api, 'eu-west-1');
    if (action === 'expiry') vi.useFakeTimers();
    const expiration = action === 'expiry' ? new Date(Date.now() + 1000) : undefined;
    await session.connect({ ...credentials, expiration });
    session.setWriteEnabled(true);
    const request = session.createSecret(input);
    const signal = api.create.mock.calls[0][1];
    if (action === 'disconnect') session.disconnect();
    if (action === 'reconnect') await session.connect(credentials);
    if (action === 'region') await session.changeRegion('us-east-1');
    if (action === 'expiry') await vi.advanceTimersByTimeAsync(1000);
    pending.resolve({ ...secret, arn: 'stale-write', name: 'stale-write' });
    expect(await request).toBe(false);
    expect(signal.aborted).toBe(true);
    expect(session.state.writeEnabled).toBe(false);
    expect(session.state.mutationLoading).toBe(false);
    expect(session.state.mutationNotice).toBeUndefined();
    expect(JSON.stringify(session.state)).not.toContain('stale-write');
    session.disconnect();
  });

  it('keeps local writes when a pending page returns stale list results', async () => {
    const page = deferred<{ secrets: SecretSummary[] }>();
    const pendingValue = deferred<SecretValue>();
    const api = apiFixture();
    api.list.mockResolvedValueOnce({ secrets: [secret], nextToken: 'pending' }).mockReturnValueOnce(page.promise);
    api.value.mockReturnValueOnce(pendingValue.promise);
    const session = new Session(() => api, 'eu-west-1');
    const connection = session.connect(credentials);
    await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));

    session.setWriteEnabled(true);
    await session.createSecret(input);
    await session.selectSecret(secret);
    const reveal = session.revealValue();
    expect(await session.deleteSecret(7)).toBe(true);
    expect(api.value.mock.calls[0][1].aborted).toBe(true);
    pendingValue.resolve({ ...value, stages: [] });
    page.resolve({ secrets: [secret, { ...secret, arn: 'other', name: 'other' }] });
    await Promise.all([connection, reveal]);
    expect(session.state.selected).toBeUndefined();
    expect(session.state.secrets.map(({ name }) => name)).toEqual(['dev/new', 'other']);
    session.disconnect();
  });
});

describe('secret rename', () => {
  const renamed = {
    ...secret,
    arn: secret.arn.replace('dev/example', 'prod/renamed'),
    name: 'prod/renamed',
  };

  it('checks permission to write, validates the new name and selects the copy with its value hidden', async () => {
    const api = apiFixture();
    api.copySecret.mockResolvedValue({ secret: renamed, sourceVersionId: 'current-version' });
    api.describe.mockResolvedValueOnce(metadata).mockResolvedValueOnce({ ...metadata, ...renamed });
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    await session.selectSecret(secret);
    await session.revealValue();

    expect(await session.renameSecret(renamed.name, 7)).toBe(false);
    session.setWriteEnabled(true);
    expect(await session.renameSecret(secret.name, 7)).toBe(false);
    expect(await session.renameSecret('invalid name', 7)).toBe(false);
    expect(await session.renameSecret(renamed.name, 6)).toBe(false);
    expect(api.checkCopy).not.toHaveBeenCalled();

    expect(await session.renameSecret(` ${renamed.name} `, 14)).toBe(true);
    expect(api.checkCopy).toHaveBeenCalledExactlyOnceWith(secret.arn, renamed.name, expect.any(AbortSignal));
    expect(api.checkRenameSource).toHaveBeenCalledExactlyOnceWith(secret.arn, 'current-version', expect.any(AbortSignal));
    expect(api.scheduleDeletion).toHaveBeenCalledExactlyOnceWith(secret.arn, 14, expect.any(AbortSignal));
    expect(api.checkRenameSource.mock.invocationCallOrder[0]).toBeLessThan(api.scheduleDeletion.mock.invocationCallOrder[0]);
    expect(session.state.secrets).toEqual([renamed]);
    expect(session.state.selected?.summary).toEqual(renamed);
    expect(session.state.selected?.value).toBeUndefined();
    expect(api.value).toHaveBeenCalledOnce();
    session.disconnect();
  });

  it('reports the confirmed copy and keeps the original selected if it changed during rename', async () => {
    const api = apiFixture();
    api.copySecret.mockResolvedValue({ secret: renamed, sourceVersionId: 'previous-version' });
    api.checkRenameSource.mockRejectedValue(new DOMException('private AWS detail', 'CopySourceChanged'));
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);
    await session.selectSecret(secret);

    expect(await session.renameSecret(renamed.name, 7)).toBe(false);
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    expect(session.state.secrets).toEqual([secret, renamed]);
    expect(session.state.selected?.summary).toEqual(secret);
    expect(session.state.mutationError).toContain(`Copied to “${renamed.name}”. The original was kept.`);
    expect(session.state.mutationError).not.toContain('private AWS detail');
    session.disconnect();
  });
});

describe('folder writes', () => {
  const prefix = 'staging/app1/';
  const destination = 'staging/app2/';
  const summary = (name: string): SecretSummary => ({ ...secret, arn: `${secret.arn.split(':secret:')[0]}:secret:${name}-AbCdEf`, name });
  const primary = summary(`${prefix}token`);
  const nested = summary(`${prefix}nested/password`);
  const sourceArns = [primary.arn, nested.arn];

  it('schedules deletion for the exact folder prefix and clears a deleted selection', async () => {
    const sameName = summary('staging/app1');
    const sameBeginning = summary('staging/app10/token');
    const api = apiFixture();
    api.list.mockResolvedValue({ secrets: [nested, sameName, sameBeginning, primary] });
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    expect(await session.deleteFolder(prefix, 14, sourceArns)).toBe(false);
    session.setWriteEnabled(true);
    await session.selectSecret(nested);
    expect(await session.deleteFolder(prefix, 6, sourceArns)).toBe(false);
    expect(api.scheduleDeletion).not.toHaveBeenCalled();

    expect(await session.deleteFolder(prefix, 14, sourceArns)).toBe(true);
    expect(api.scheduleDeletion.mock.calls.map(([arn, days]) => [arn, days]).sort()).toEqual([
      [nested.arn, 14], [primary.arn, 14],
    ]);
    expect(api.value).not.toHaveBeenCalled();
    expect(session.state.selected).toBeUndefined();
    expect(session.state.secrets).toEqual([sameName, sameBeginning]);
    session.disconnect();
  });

  it('blocks writes during pagination and rejects a confirmation from a changed list', async () => {
    const page = deferred<{ secrets: SecretSummary[] }>();
    const api = apiFixture();
    api.list.mockResolvedValueOnce({ secrets: [primary], nextToken: 'next' }).mockReturnValueOnce(page.promise);
    const session = new Session(() => api, 'eu-west-1');
    const loading = session.connect(credentials);
    await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    session.setWriteEnabled(true);
    expect(await session.deleteFolder(prefix, 7, [primary.arn])).toBe(false);
    expect(await session.renameFolder(prefix, destination, 7, [primary.arn])).toBe(false);
    expect(await session.cloneFolder(prefix, destination, [primary.arn])).toBe(false);

    page.resolve({ secrets: [nested] });
    await loading;
    expect(await session.deleteFolder(prefix, 7, [primary.arn])).toBe(false);
    expect(await session.cloneFolder(prefix, destination, [primary.arn])).toBe(false);
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    expect(api.checkCopy).not.toHaveBeenCalled();
    session.disconnect();
  });

  it('retains a failed deletion for retry while removing successful deletions', async () => {
    const api = apiFixture();
    api.list.mockResolvedValue({ secrets: [primary, nested] });
    api.scheduleDeletion.mockImplementation(async (arn) => {
      if (arn === nested.arn) throw Object.assign(new Error('private AWS detail'), { name: 'AccessDeniedException' });
    });
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);

    expect(await session.deleteFolder(prefix, 7, sourceArns)).toBe(true);
    expect(session.state.secrets).toEqual([nested]);
    expect(session.state.mutationFailures).toEqual([{ name: nested.name, message: expect.stringContaining('permission') }]);
    expect(JSON.stringify(session.state)).not.toContain('private AWS detail');
    api.scheduleDeletion.mockResolvedValue(undefined);
    expect(await session.deleteFolder(prefix, 7, [nested.arn])).toBe(true);
    expect(session.state.secrets).toEqual([]);
    expect(session.state.mutationFailures).toBeUndefined();
    session.disconnect();
  });

  it('leaves a replica untouched so it cannot be deleted without recovery', async () => {
    const api = apiFixture();
    api.list.mockResolvedValue({ secrets: [primary, nested] });
    api.describe.mockImplementation(async (arn) => arn === nested.arn
      ? { ...metadata, ...nested, primaryRegion: 'us-east-1' }
      : { ...metadata, ...primary, primaryRegion: 'eu-west-1' });
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);

    expect(await session.deleteFolder(prefix, 7, sourceArns)).toBe(true);
    expect(api.scheduleDeletion).toHaveBeenCalledExactlyOnceWith(primary.arn, 7, expect.any(AbortSignal));
    expect(session.state.secrets).toEqual([nested]);
    expect(session.state.mutationFailures?.map(({ name }) => name)).toEqual([nested.name]);
    session.disconnect();
  });

  it('blocks copies inside the original folder and known destination conflicts', async () => {
    const api = apiFixture();
    api.list.mockResolvedValue({ secrets: [primary, nested, summary(`${destination}token`)] });
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    expect(await session.renameFolder(prefix, destination, 7, sourceArns)).toBe(false);
    session.setWriteEnabled(true);
    for (const invalidDestination of [prefix, `${prefix}archive/`, destination]) {
      expect(await session.renameFolder(prefix, invalidDestination, 7, sourceArns)).toBe(false);
      expect(session.state.mutationError).toBeTruthy();
    }
    expect(api.copySecret).not.toHaveBeenCalled();
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    session.disconnect();
  });

  it('can move a folder to its parent when every new name leaves the original folder', async () => {
    const api = apiFixture();
    api.list.mockResolvedValue({ secrets: [primary, nested] });
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);

    expect(await session.renameFolder(prefix, 'staging/', 7, sourceArns)).toBe(true);
    expect(session.state.secrets.map(({ name }) => name)).toEqual(['staging/nested/password', 'staging/token']);
    session.disconnect();
  });

  it('clones the full folder with nested names intact and keeps all originals', async () => {
    const neighbor = summary('staging/app10/token');
    const api = apiFixture();
    api.list.mockResolvedValue({ secrets: [primary, nested, neighbor] });
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    expect(await session.cloneFolder(prefix, destination, sourceArns)).toBe(false);
    session.setWriteEnabled(true);
    await session.selectSecret(nested);

    expect(await session.cloneFolder(prefix, `${prefix}backup`, sourceArns)).toBe(false);
    expect(api.checkCopy).not.toHaveBeenCalled();
    expect(await session.cloneFolder(prefix, destination.slice(0, -1), sourceArns)).toBe(true);
    expect(api.copySecret.mock.calls.map(([arn, name]) => [arn, name])).toEqual([
      [nested.arn, `${destination}nested/password`], [primary.arn, `${destination}token`],
    ]);
    expect(api.checkCopy.mock.invocationCallOrder[1]).toBeLessThan(api.copySecret.mock.invocationCallOrder[0]);
    expect(api.checkRenameSource).not.toHaveBeenCalled();
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    expect(api.value).not.toHaveBeenCalled();
    expect(session.state.secrets.map(({ name }) => name)).toEqual([
      nested.name, primary.name, neighbor.name, `${destination}nested/password`, `${destination}token`,
    ]);
    expect(session.state.selected?.summary).toEqual(nested);
    expect(session.state.mutationNotice).toBe('2 of 2 secrets cloned.');
    session.disconnect();
  });

  it('reports a failed clone and leaves confirmed copies available', async () => {
    const api = apiFixture();
    api.list.mockResolvedValue({ secrets: [primary, nested] });
    api.copySecret.mockRejectedValueOnce(new DOMException('private AWS detail', 'AccessDeniedException'));
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);

    expect(await session.cloneFolder(prefix, destination, sourceArns)).toBe(true);
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    expect(session.state.secrets.map(({ name }) => name)).toEqual([nested.name, primary.name, `${destination}token`]);
    expect(session.state.mutationNotice).toBe('1 of 2 secrets cloned. 1 failed.');
    expect(session.state.mutationFailures).toEqual([{ name: nested.name, message: expect.stringContaining('permission') }]);
    expect(JSON.stringify(session.state)).not.toContain('private AWS detail');
    session.disconnect();
  });

  it('finishes the whole rename preflight before creating or deleting any secrets', async () => {
    const api = apiFixture();
    api.list.mockResolvedValue({ secrets: [primary, nested] });
    api.checkCopy.mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Object.assign(new Error('private AWS detail'), { name: 'ResourceExistsException' }));
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);

    expect(await session.renameFolder(prefix, destination, 7, sourceArns)).toBe(false);
    expect(api.checkCopy).toHaveBeenCalledTimes(2);
    expect(api.copySecret).not.toHaveBeenCalled();
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    expect(JSON.stringify(session.state)).not.toContain('private AWS detail');
    session.disconnect();
  });

  it('copies with the nested suffix intact and keeps originals when copying or verifying fails', async () => {
    const blocked = summary(`${prefix}blocked`);
    const pending = summary(`${prefix}pending`);
    const api = apiFixture();
    api.list.mockResolvedValue({ secrets: [nested, blocked, pending] });
    api.copySecret.mockImplementation(async (arn, name) => {
      if (arn === blocked.arn) throw new Error('private copy failure');
      return { secret: summary(name), sourceVersionId: 'current-version-id' };
    });
    api.checkRenameSource.mockImplementation(async (arn) => {
      if (arn === pending.arn) throw Object.assign(new Error('private verification failure'), { name: 'CopySourceChanged' });
    });
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);

    expect(await session.renameFolder(prefix, destination.slice(0, -1), 10, [nested.arn, blocked.arn, pending.arn])).toBe(true);
    expect(api.copySecret).toHaveBeenCalledTimes(3);
    expect(api.copySecret).toHaveBeenCalledWith(nested.arn, `${destination}nested/password`, expect.any(String), expect.any(AbortSignal));
    expect(api.checkRenameSource).toHaveBeenCalledWith(nested.arn, 'current-version-id', expect.any(AbortSignal));
    expect(api.scheduleDeletion).toHaveBeenCalledExactlyOnceWith(nested.arn, 10, expect.any(AbortSignal));
    const copyIndex = api.copySecret.mock.calls.findIndex(([arn]) => arn === nested.arn);
    const checkIndex = api.checkRenameSource.mock.calls.findIndex(([arn]) => arn === nested.arn);
    expect(api.copySecret.mock.invocationCallOrder[copyIndex]).toBeLessThan(api.scheduleDeletion.mock.invocationCallOrder[0]);
    expect(api.checkRenameSource.mock.invocationCallOrder[checkIndex]).toBeLessThan(api.scheduleDeletion.mock.invocationCallOrder[0]);
    expect(session.state.secrets.map(({ name }) => name)).toEqual([
      blocked.name, pending.name, `${destination}nested/password`, `${destination}pending`,
    ]);
    expect(session.state.mutationFailures?.map(({ name }) => name).sort()).toEqual([blocked.name, pending.name]);
    expect(JSON.stringify(session.state)).not.toContain('private');
    session.disconnect();
  });

  it('stops the rename and drops the result of a late copy after a region change', async () => {
    const copy = deferred<{ secret: SecretSummary; sourceVersionId: string }>();
    const api = apiFixture();
    api.list.mockResolvedValueOnce({ secrets: [primary, nested] });
    api.copySecret.mockReturnValueOnce(copy.promise);
    const session = new Session(() => api, 'eu-west-1');
    await session.connect(credentials);
    session.setWriteEnabled(true);
    const rename = session.renameFolder(prefix, destination, 7, sourceArns);
    await vi.waitFor(() => expect(api.copySecret).toHaveBeenCalledOnce());
    const signal = api.copySecret.mock.calls[0][3];

    await session.changeRegion('us-east-1');
    copy.resolve({ secret: summary(`${destination}nested/password`), sourceVersionId: 'current-version-id' });
    expect(await rename).toBe(false);
    expect(signal.aborted).toBe(true);
    expect(api.copySecret).toHaveBeenCalledOnce();
    expect(api.checkRenameSource).not.toHaveBeenCalled();
    expect(api.scheduleDeletion).not.toHaveBeenCalled();
    expect(session.state.secrets).toEqual([secret]);
    expect(session.state.mutationNotice).toBeUndefined();
    session.disconnect();
  });
});
