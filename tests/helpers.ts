import { vi } from 'vitest';
import type { Credentials, SecretMetadata, SecretsApi, SecretSummary } from '../src/types';

// Synthetic fixtures only; no account credentials or secret values are used.
export const credentials = {
  accessKeyId: 'ASIA' + 'A'.repeat(16),
  secretAccessKey: 'b'.repeat(40),
  sessionToken: 'synthetic-session-token',
} satisfies Credentials;
export const accessKeys = {
  accessKeyId: 'AKIA' + 'A'.repeat(16),
  secretAccessKey: credentials.secretAccessKey,
} satisfies Credentials;
export const secret: SecretSummary = {
  arn: 'arn:aws:secretsmanager:eu-west-1:123456789012:secret:dev/example-AbCdEf',
  name: 'dev/example',
  description: 'Synthetic fixture',
  changedAt: new Date('2026-10-01T12:00:00Z'),
};
export const metadata: SecretMetadata = { ...secret, tags: [], rotationEnabled: false };

export function apiFixture() {
  return {
    identity: vi.fn<SecretsApi['identity']>().mockResolvedValue({ account: '123456789012', name: 'ReadOnly', arn: 'arn:aws:sts::123456789012:assumed-role/AWSReservedSSO_ReadOnly_0123456789abcdef/test' }),
    list: vi.fn<SecretsApi['list']>().mockResolvedValue({ secrets: [secret] }),
    describe: vi.fn<SecretsApi['describe']>().mockResolvedValue(metadata),
    value: vi.fn<SecretsApi['value']>().mockResolvedValue({ text: 'synthetic-value', kind: 'text', stages: ['AWSCURRENT'] }),
    create: vi.fn<SecretsApi['create']>().mockImplementation(async ({ name, description }) => ({
      arn: `${secret.arn.split(':secret:')[0]}:secret:${name}-AbCdEf`, name, description,
    })),
    update: vi.fn<SecretsApi['update']>().mockResolvedValue(undefined),
    scheduleDeletion: vi.fn<SecretsApi['scheduleDeletion']>().mockResolvedValue(undefined),
    checkCopy: vi.fn<SecretsApi['checkCopy']>().mockResolvedValue(undefined),
    copySecret: vi.fn<SecretsApi['copySecret']>().mockImplementation(async (_arn, name) => ({
      secret: { arn: `${secret.arn.split(':secret:')[0]}:secret:${name}-AbCdEf`, name, description: '' },
      sourceVersionId: 'synthetic-version',
    })),
    checkRenameSource: vi.fn<SecretsApi['checkRenameSource']>().mockResolvedValue(undefined),
    destroy: vi.fn(),
  };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
