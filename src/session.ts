import { DELETION_RECOVERY_DAYS, isRegion } from './config';
import { validateCredentials } from './credentials';
import type {
  ApiFactory, CreateSecretInput, Credentials, Identity, SecretMetadata, SecretSummary,
  SecretValue, SecretWriteValue, SecretsApi,
} from './types';

export interface SelectedSecret {
  summary: SecretSummary;
  metadata?: SecretMetadata;
  metadataLoading: boolean;
  metadataError?: string;
  value?: SecretValue;
  valueLoading: boolean;
  valueError?: string;
}

export interface SessionState {
  status: 'disconnected' | 'connecting' | 'connected';
  region: string;
  identity?: Identity;
  expiration?: Date;
  notice?: string;
  secrets: SecretSummary[];
  nextToken?: string;
  listLoading: boolean;
  listError?: string;
  selected?: SelectedSecret;
  autoReveal: boolean;
  writeEnabled: boolean;
  mutationLoading: boolean;
  mutationProgress?: string;
  mutationError?: string;
  mutationNotice?: string;
  mutationFailures?: { name: string; message: string }[];
}

type SessionChange = 'mutation-feedback-cleared';
type SessionListener = (state: SessionState, change?: SessionChange) => void;

export function isListComplete(state: SessionState): boolean {
  return state.status === 'connected' && !state.listLoading && !state.nextToken && !state.listError;
}

function errorName(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error && typeof error.name === 'string') return error.name;
  return '';
}

const expiredCredentialsNotice = 'Your AWS credentials have expired. Enter fresh credentials to reconnect.';
const validSecretName = /^[a-zA-Z0-9/_+=.@-]{1,512}$/;
const secretNameError = 'Enter a name of 1 to 512 characters using letters, numbers, or / _ + = . @ -.';

type SecretTarget = { source: SecretSummary; destination?: string };
type SecretMutation = { action: 'delete' | 'rename'; recoveryDays: number } | { action: 'clone' };
const mutationLabels = {
  clone: { progress: 'Cloning', completed: 'cloned' },
  delete: { progress: 'Scheduling deletion for', completed: 'scheduled for deletion' },
  rename: { progress: 'Renaming', completed: 'renamed' },
};

export function friendlyError(error: unknown): string {
  const name = errorName(error);
  if (name === 'AccessDeniedException' || name === 'AccessDenied') return 'Your AWS identity does not have permission for this action. Reading or writing a secret may also require access to its KMS key.';
  if (name === 'ResourceNotFoundException') return 'The secret was not found in this region. It may have been deleted.';
  if (name === 'ResourceExistsException') return 'A secret with this name already exists in this region.';
  if (name === 'CopyUnsupportedSecret') return 'This operation supports standalone secrets without rotation, replication, a resource policy, or custom or pending version labels.';
  if (name === 'CopySourceChanged') return 'The original secret changed during the operation.';
  if (name === 'CopySourceUnavailable') return 'The original secret is scheduled for deletion or has no current value.';
  if (name === 'CopyUnconfirmed') return 'AWS did not confirm the new secret. Check the destination before retrying.';
  if (name === 'DeleteReplica') return 'This secret is a replica. Manage its deletion from the primary region.';
  if (name === 'DecryptionFailure') return 'AWS could not decrypt the value. Check the KMS key and your AWS permissions.';
  if (name === 'EncryptionFailure') return 'AWS could not encrypt the value. Check the KMS key and your AWS permissions.';
  if (name === 'ThrottlingException' || name === 'TooManyRequestsException') return 'AWS is limiting requests. Try again shortly.';
  if (name === 'InvalidRequestException') return 'This action is unavailable for the secret. It may be scheduled for deletion.';
  if (name === 'SignatureDoesNotMatch' || name === 'InvalidSignatureException') return 'The request signature could not be verified. Check your credentials and device clock.';
  if (name === 'CredentialsProviderError') return 'The AWS credentials could not be used. Check them and reconnect.';
  if (name === 'TimeoutError' || name === 'TypeError' || name === 'NetworkError') return 'Could not connect to AWS. Check your connection and access to this region.';
  return 'The AWS request failed. Try again or check your AWS permissions.';
}

function validateWriteValue(value: SecretWriteValue): string | undefined {
  let bytes: number;
  try {
    bytes = value.kind === 'binary' ? atob(value.text).length : new TextEncoder().encode(value.text).length;
  } catch {
    return 'Enter a valid Base64 value.';
  }
  if (!bytes) return 'Enter a secret value.';
  if (bytes > 65_536) return 'The secret value must be 65,536 bytes or less.';
}

function validateRecoveryDays(days: number): string | undefined {
  const { min, max } = DELETION_RECOVERY_DAYS;
  if (!Number.isInteger(days) || days < min || days > max) return `Enter a whole number from ${min} to ${max} days.`;
}

export class Session {
  #state: SessionState;
  #listeners = new Set<SessionListener>();
  #credentials?: Credentials;
  #api?: SecretsApi;
  #removedFromListing = new Set<string>();
  #sessionAbort = new AbortController();
  #listAbort?: AbortController;
  #detailAbort = new AbortController();
  #valueAbort = new AbortController();
  #expiryTimer?: ReturnType<typeof setTimeout>;
  #tabVisible = true;
  #autoRevealPending = false;

  constructor(private factory: ApiFactory, region: string, autoReveal = false) {
    if (!isRegion(region)) throw new Error('Unsupported region');
    this.#state = this.empty(region, autoReveal);
  }

  private empty(region: string, autoReveal: boolean, notice?: string): SessionState {
    return { status: 'disconnected', region, notice, secrets: [], listLoading: false, autoReveal, writeEnabled: false, mutationLoading: false };
  }

  get state(): SessionState { return this.#state; }

  subscribe(listener: SessionListener): () => void {
    this.#listeners.add(listener);
    listener(this.#state);
    return () => this.#listeners.delete(listener);
  }

  private update(patch: Partial<SessionState>, change?: SessionChange): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener(this.#state, change);
  }

  private updateSelected(patch: Partial<SelectedSecret>): void {
    const selected = this.#state.selected;
    if (selected) this.update({ selected: { ...selected, ...patch } });
  }

  private abortValueRequest(): void {
    this.#autoRevealPending = false;
    this.#valueAbort.abort();
    this.#valueAbort = new AbortController();
  }

  private abortSecretRequests(): void {
    this.#detailAbort.abort();
    this.#detailAbort = new AbortController();
    this.abortValueRequest();
  }

  private clearRequests(): void {
    this.#sessionAbort.abort();
    this.#sessionAbort = new AbortController();
    this.#listAbort?.abort();
    this.#listAbort = undefined;
    this.abortSecretRequests();
    clearTimeout(this.#expiryTimer);
    this.#expiryTimer = undefined;
    this.#removedFromListing.clear();
    this.#api?.destroy();
    this.#api = undefined;
  }

  disconnect(notice?: string): void {
    this.clearRequests();
    this.#credentials = undefined;
    this.#state = this.empty(this.#state.region, this.#state.autoReveal, notice);
    this.update({});
  }

  checkExpiry(): void {
    clearTimeout(this.#expiryTimer);
    const expiration = this.#credentials?.expiration?.getTime();
    if (expiration === undefined) return;
    const remaining = expiration - Date.now();
    if (remaining <= 0) {
      this.disconnect(expiredCredentialsNotice);
      return;
    }
    this.#expiryTimer = setTimeout(() => this.checkExpiry(), Math.min(remaining, 2_147_483_647));
  }

  private isSessionActive(signal: AbortSignal): boolean {
    if (signal.aborted) return false;
    this.checkExpiry();
    return !signal.aborted;
  }

  private handleFailure(error: unknown, signal: AbortSignal): boolean {
    if (!this.isSessionActive(signal)) return true;
    const name = errorName(error);
    if (name === 'ExpiredToken' || name === 'ExpiredTokenException') {
      this.disconnect(expiredCredentialsNotice);
      return true;
    }
    if (name === 'InvalidClientTokenId' || name === 'UnrecognizedClientException') {
      this.disconnect('AWS rejected the credentials. Check them and reconnect.');
      return true;
    }
    return false;
  }

  async connect(input: Credentials): Promise<void> {
    const credentials = validateCredentials(input);
    this.disconnect();
    const signal = this.#sessionAbort.signal;
    this.#credentials = credentials;
    this.#api = this.factory(credentials, this.#state.region);
    const api = this.#api;
    this.update({ status: 'connecting', expiration: credentials.expiration });
    this.checkExpiry();
    try {
      const identity = await api.identity(signal);
      if (!this.isSessionActive(signal)) return;
      this.update({ status: 'connected', identity });
      await this.refresh();
    } catch (error) {
      if (!this.handleFailure(error, signal)) this.disconnect(friendlyError(error));
    }
  }

  async changeRegion(region: string): Promise<void> {
    if (!isRegion(region) || region === this.#state.region) return;
    this.checkExpiry();
    const connected = this.#state.status === 'connected' && this.#credentials;
    this.clearRequests();
    const next = this.empty(region, this.#state.autoReveal);
    if (!connected) {
      this.#credentials = undefined;
      this.#state = next;
      this.update({});
      return;
    }
    this.#api = this.factory(connected, region);
    this.#state = { ...next, status: 'connected', identity: this.#state.identity, expiration: connected.expiration };
    this.update({});
    this.checkExpiry();
    await this.refresh();
  }

  async refresh(): Promise<void> {
    if (this.#state.mutationProgress) return;
    this.abortSecretRequests();
    this.#removedFromListing.clear();
    this.update({ selected: undefined, secrets: [], nextToken: undefined, listError: undefined });
    await this.loadAll();
  }

  async retryList(): Promise<void> {
    if (this.#state.listLoading || this.#state.mutationProgress) return;
    if (this.#state.nextToken) await this.loadAll();
    else await this.refresh();
  }

  private async loadAll(): Promise<void> {
    this.checkExpiry();
    if (!this.#api || this.#state.status !== 'connected') return;
    this.#listAbort?.abort();
    this.#listAbort = new AbortController();
    const { signal } = this.#listAbort;
    const api = this.#api;
    let token = this.#state.nextToken;
    const requestedTokens = new Set<string>();
    this.update({ listLoading: true, listError: undefined });
    try {
      do {
        if (!this.isSessionActive(signal)) return;
        if (token) {
          if (requestedTokens.has(token)) throw new Error('RepeatedPaginationToken');
          requestedTokens.add(token);
        }
        const page = await api.list(signal, token);
        if (!this.isSessionActive(signal)) return;
        // A write may have changed the list while this page was in flight.
        const additions = page.secrets.filter(({ arn }) => !this.#removedFromListing.has(arn));
        token = page.nextToken || undefined;
        this.update({ secrets: this.mergeSecrets(additions), nextToken: token, listLoading: Boolean(token) });
      } while (token);
    } catch (error) {
      if (!this.handleFailure(error, signal)) this.update({ listLoading: false, listError: friendlyError(error) });
    }
  }

  closeSecret(): void {
    this.abortSecretRequests();
    this.update({ selected: undefined });
  }

  async selectSecret(summary: SecretSummary): Promise<void> {
    this.checkExpiry();
    const api = this.#api;
    if (!api || this.#state.status !== 'connected' || this.#removedFromListing.has(summary.arn)) return;
    this.abortSecretRequests();
    const signal = this.#detailAbort.signal;
    this.#autoRevealPending = this.#state.autoReveal && this.#tabVisible;
    this.update({ selected: { summary, metadataLoading: true, valueLoading: false } });
    try {
      const metadata = await api.describe(summary.arn, signal);
      if (!this.isSessionActive(signal)) return;
      if (metadata.deletedAt) {
        this.abortValueRequest();
        this.updateSelected({ metadata, metadataLoading: false, value: undefined, valueLoading: false, valueError: undefined });
      } else {
        this.updateSelected({ metadata, metadataLoading: false });
      }
    } catch (error) {
      if (this.handleFailure(error, signal)) return;
      this.updateSelected({ metadataLoading: false, metadataError: friendlyError(error) });
    }
    if (!signal.aborted && this.#autoRevealPending) await this.revealValue();
  }

  async setAutoReveal(enabled: boolean): Promise<void> {
    this.checkExpiry();
    if (this.#state.autoReveal === enabled) return;
    if (!enabled) this.hideValue();
    this.update({ autoReveal: enabled });
    const selected = this.#state.selected;
    if (!enabled || !this.#tabVisible || !selected) return;
    if (selected.metadataLoading) this.#autoRevealPending = true;
    else await this.revealValue();
  }

  setTabVisible(visible: boolean): void {
    this.#tabVisible = visible;
    if (!visible) this.hideValue();
  }

  hideValue(): void {
    this.abortValueRequest();
    this.updateSelected({ value: undefined, valueLoading: false, valueError: undefined });
  }

  async readSelectedValue(signal: AbortSignal): Promise<SecretValue | undefined> {
    this.checkExpiry();
    const selected = this.#state.selected;
    const api = this.#api;
    if (!api || !selected || selected.metadata?.deletedAt || signal.aborted) return;
    if (selected.value) return selected.value;
    const detailSignal = this.#detailAbort.signal;
    try {
      const value = await api.value(selected.summary.arn, signal);
      if (!signal.aborted && this.isSessionActive(detailSignal)) return value;
    } catch (error) {
      if (!signal.aborted && !this.handleFailure(error, detailSignal)) throw error;
    }
  }

  async revealValue(): Promise<void> {
    this.checkExpiry();
    this.#autoRevealPending = false;
    const selected = this.#state.selected;
    if (!this.#tabVisible || !this.#api || !selected || selected.metadata?.deletedAt || selected.value || selected.valueLoading) return;
    const signal = this.#valueAbort.signal;
    this.updateSelected({ valueLoading: true, valueError: undefined });
    try {
      const value = await this.readSelectedValue(signal);
      if (!signal.aborted) this.updateSelected({ value, valueLoading: false });
    } catch (error) {
      if (!signal.aborted) this.updateSelected({ valueLoading: false, valueError: friendlyError(error) });
    }
  }

  setWriteEnabled(enabled: boolean): void {
    this.checkExpiry();
    if (this.#state.status !== 'connected' || this.#state.mutationLoading || this.#state.writeEnabled === enabled) return;
    this.update({ writeEnabled: enabled, mutationError: undefined, mutationNotice: undefined, mutationFailures: undefined });
  }

  clearMutationFeedback(): void {
    if (this.#state.mutationError || this.#state.mutationNotice || this.#state.mutationFailures) {
      this.update({ mutationError: undefined, mutationNotice: undefined, mutationFailures: undefined }, 'mutation-feedback-cleared');
    }
  }

  private canWrite(): boolean {
    this.checkExpiry();
    return this.#state.status === 'connected' && this.#state.writeEnabled && !this.#state.mutationLoading;
  }

  private writableSecret(): SecretSummary | undefined {
    if (!this.canWrite()) return;
    const selected = this.#state.selected;
    if (!selected || selected.metadata?.deletedAt) return;
    return selected.summary;
  }

  private rejectMutation(message: string): false {
    this.update({ mutationError: message, mutationNotice: undefined, mutationFailures: undefined });
    return false;
  }

  private mergeSecrets(additions: SecretSummary[]): SecretSummary[] {
    const unique = new Map(this.#state.secrets.map((secret) => [secret.arn, secret]));
    for (const secret of additions) unique.set(secret.arn, secret);
    return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  private removeFromListing(arn: string): void {
    const selected = this.#state.selected;
    const removingSelection = selected?.summary.arn === arn;
    if (removingSelection) this.abortSecretRequests();
    this.#removedFromListing.add(arn);
    this.update({
      selected: removingSelection ? undefined : selected,
      secrets: this.#state.secrets.filter((secret) => secret.arn !== arn),
    });
  }

  private async mutate<T>(
    request: (api: SecretsApi, signal: AbortSignal) => Promise<T>,
    success: (result: T) => Partial<SessionState>,
    mutationProgress?: string,
  ): Promise<boolean> {
    const api = this.#api;
    const signal = this.#sessionAbort.signal;
    if (!api) return false;
    this.update({ mutationLoading: true, mutationProgress, mutationError: undefined, mutationNotice: undefined, mutationFailures: undefined });
    if (signal.aborted) return false;
    try {
      const result = await request(api, signal);
      if (!this.isSessionActive(signal)) return false;
      const patch = success(result);
      this.update({ ...patch, mutationLoading: false, mutationProgress: undefined });
      return !patch.mutationError;
    } catch (error) {
      if (!this.handleFailure(error, signal)) {
        this.update({ mutationLoading: false, mutationProgress: undefined, mutationError: friendlyError(error) });
      }
      return false;
    }
  }

  async createSecret(input: Omit<CreateSecretInput, 'requestToken'>, requestToken?: string): Promise<boolean> {
    if (!this.canWrite()) return false;
    const name = input.name.trim();
    if (!validSecretName.test(name)) return this.rejectMutation(secretNameError);
    if (Array.from(input.description).length > 2048) {
      return this.rejectMutation('The description must be 2,048 characters or less.');
    }
    const error = validateWriteValue(input.value);
    if (error) return this.rejectMutation(error);
    return this.mutate(
      (api, signal) => api.create({ ...input, name, requestToken: requestToken ?? crypto.randomUUID() }, signal),
      (secret) => ({ secrets: this.mergeSecrets([secret]), mutationNotice: 'Secret created.' }),
    );
  }

  async updateSecret(value: SecretWriteValue, requestToken?: string): Promise<boolean> {
    const source = this.writableSecret();
    if (!source) return false;
    const error = validateWriteValue(value);
    if (error) return this.rejectMutation(error);
    return this.mutate(
      (api, signal) => api.update(source.arn, value, requestToken ?? crypto.randomUUID(), signal),
      () => {
        const current = this.#state.selected;
        const mutationNotice = 'Secret value saved.';
        if (current?.summary.arn !== source.arn) return { mutationNotice };
        this.abortValueRequest();
        return { mutationNotice, selected: { ...current, value: undefined, valueLoading: false, valueError: undefined } };
      },
    );
  }

  async deleteSecret(recoveryDays: number): Promise<boolean> {
    const source = this.writableSecret();
    if (!source) return false;
    return this.mutateSecrets([{ source }], { action: 'delete', recoveryDays }, 'secret');
  }

  async renameSecret(destination: string, recoveryDays: number): Promise<boolean> {
    const source = this.writableSecret();
    if (!source) return false;
    const name = destination.trim();
    if (!validSecretName.test(name)) return this.rejectMutation(secretNameError);
    if (name === source.name) return this.rejectMutation('Enter a different name for the secret.');
    if (this.#state.secrets.some((secret) => secret.name === name)) {
      return this.rejectMutation(`A secret named “${name}” already exists in this region.`);
    }
    return this.mutateSecrets([{ source, destination: name }], { action: 'rename', recoveryDays }, 'secret');
  }

  async deleteFolder(prefix: string, recoveryDays: number, expectedArns: readonly string[]): Promise<boolean> {
    return this.mutateFolder(prefix, expectedArns, { action: 'delete', recoveryDays });
  }

  async renameFolder(prefix: string, destination: string, recoveryDays: number, expectedArns: readonly string[]): Promise<boolean> {
    return this.mutateFolder(prefix, expectedArns, { action: 'rename', recoveryDays }, destination);
  }

  async cloneFolder(prefix: string, destination: string, expectedArns: readonly string[]): Promise<boolean> {
    return this.mutateFolder(prefix, expectedArns, { action: 'clone' }, destination);
  }

  private async mutateFolder(
    prefix: string, expectedArns: readonly string[], operation: SecretMutation, destination?: string,
  ): Promise<boolean> {
    if (!this.canWrite()) return false;
    if (!isListComplete(this.#state)) {
      return this.rejectMutation('Load the complete secret list before changing a folder.');
    }
    const sources = prefix.endsWith('/') ? this.#state.secrets.filter((secret) => secret.name.startsWith(prefix)) : [];
    const expected = new Set(expectedArns);
    if (!sources.length || sources.length !== expected.size || sources.some(({ arn }) => !expected.has(arn))) {
      return this.rejectMutation('The folder contents changed. Reopen the folder action to confirm which secrets to change.');
    }

    if (operation.action === 'delete') {
      return this.mutateSecrets(sources.map((source) => ({ source })), operation, 'folder');
    }
    const name = destination?.trim() ?? '';
    const destinationPrefix = name && !name.endsWith('/') ? `${name}/` : name;
    if (!validSecretName.test(destinationPrefix)) {
      return this.rejectMutation('Enter a destination prefix using letters, numbers, or / _ + = . @ -.');
    }
    const existingNames = new Set(this.#state.secrets.map(({ name }) => name));
    const targets: SecretTarget[] = [];
    for (const source of sources) {
      const target = destinationPrefix + source.name.slice(prefix.length);
      if (target.startsWith(prefix)) {
        return this.rejectMutation('Choose a destination that places every new secret outside the original folder.');
      }
      if (!validSecretName.test(target)) {
        return this.rejectMutation(`The new name for “${source.name}” must be 512 characters or less and use valid name characters.`);
      }
      if (existingNames.has(target)) return this.rejectMutation(`A secret named “${target}” already exists in this region.`);
      targets.push({ source, destination: target });
    }
    return this.mutateSecrets(targets, operation, 'folder');
  }

  private async mutateSecrets(targets: SecretTarget[], operation: SecretMutation, scope: 'folder' | 'secret'): Promise<boolean> {
    if (operation.action !== 'clone') {
      const error = validateRecoveryDays(operation.recoveryDays);
      if (error) return this.rejectMutation(error);
    }
    const { action } = operation;
    const labels = mutationLabels[action];
    const count = targets.length;
    return this.mutate(async (api, signal): Promise<Partial<SessionState>> => {
      for (const [index, { source, destination }] of targets.entries()) {
        if (destination === undefined) continue;
        if (!this.isSessionActive(signal)) return {};
        this.update({ mutationProgress: scope === 'folder' ? `Checking ${action} ${index + 1} of ${count}…` : 'Checking destination…' });
        if (signal.aborted) return {};
        try {
          await api.checkCopy(source.arn, destination, signal);
        } catch (error) {
          if (this.handleFailure(error, signal)) return {};
          return { mutationError: `Could not ${action} “${source.name}” to “${destination}”. ${friendlyError(error)}` };
        }
      }

      const failures: NonNullable<SessionState['mutationFailures']> = [];
      for (const [index, { source, destination }] of targets.entries()) {
        if (!this.isSessionActive(signal)) return {};
        const progress = scope === 'folder' ? `${index + 1} of ${count}` : 'secret';
        this.update({ mutationProgress: `${labels.progress} ${progress}…` });
        if (signal.aborted) return {};
        let copy: SecretSummary | undefined;
        let deletionRequested = false;
        try {
          if (destination !== undefined) {
            const { secret, sourceVersionId } = await api.copySecret(source.arn, destination, crypto.randomUUID(), signal);
            if (!this.isSessionActive(signal)) return {};
            copy = secret;
            this.update({ secrets: this.mergeSecrets([secret]) });
            if (signal.aborted) return {};
            if (action === 'rename') await api.checkRenameSource(source.arn, sourceVersionId, signal);
          } else {
            const { primaryRegion, deletedAt } = await api.describe(source.arn, signal);
            if (primaryRegion && primaryRegion !== this.#state.region) throw new DOMException('', 'DeleteReplica');
            if (deletedAt) throw new DOMException('', 'InvalidRequestException');
          }
          if (operation.action === 'clone') continue;
          if (!this.isSessionActive(signal)) return {};
          deletionRequested = true;
          await api.scheduleDeletion(source.arn, operation.recoveryDays, signal);
          if (!this.isSessionActive(signal)) return {};
          const selectCopy = scope === 'secret' && this.#state.selected?.summary.arn === source.arn;
          this.removeFromListing(source.arn);
          if (copy && selectCopy && this.isSessionActive(signal) && !this.#state.selected) void this.selectSecret(copy);
        } catch (error) {
          if (this.handleFailure(error, signal)) return {};
          let message = friendlyError(error);
          if (copy) {
            const originalStatus = deletionRequested
              ? 'Check the original’s deletion status before retrying.'
              : 'The original was kept.';
            message = `Copied to “${destination}”. ${originalStatus} ${message}`;
          } else if (destination !== undefined) {
            message = `Could not confirm a copy to “${destination}”. ${message}`;
          }
          if (scope === 'secret') return { mutationError: message };
          failures.push({ name: source.name, message });
        }
      }

      if (scope === 'secret' && operation.action !== 'clone') {
        const mutationNotice = action === 'rename'
          ? `Secret renamed. The original can be recovered for ${operation.recoveryDays} days.`
          : `Deletion scheduled. This secret can be recovered for ${operation.recoveryDays} days.`;
        return { mutationNotice };
      }
      const completed = count - failures.length;
      const noun = count === 1 ? 'secret' : 'secrets';
      const summary = `${completed} of ${count} ${noun} ${labels.completed}.`;
      return {
        mutationNotice: failures.length ? `${summary} ${failures.length} failed.` : summary,
        mutationFailures: failures.length ? failures : undefined,
      };
    }, (result) => result, `Preparing ${scope} operation…`);
  }
}
