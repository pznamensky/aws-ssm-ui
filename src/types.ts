export interface Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  expiration?: Date;
}

export interface Identity {
  account: string;
  arn: string;
  name: string;
}

export interface SecretSummary {
  arn: string;
  name: string;
  description: string;
  createdAt?: Date;
  changedAt?: Date;
  accessedAt?: Date;
}

export interface SecretMetadata extends SecretSummary {
  deletedAt?: Date;
  kmsKeyId?: string;
  rotationEnabled?: boolean;
  primaryRegion?: string;
  tags: { key: string; value: string }[];
}

export interface SecretWriteValue {
  text: string;
  kind: 'text' | 'binary';
}

export interface SecretValue extends SecretWriteValue {
  versionId?: string;
  stages: string[];
}

export interface CreateSecretInput {
  name: string;
  description: string;
  value: SecretWriteValue;
  requestToken: string;
}

export interface SecretsApi {
  identity(signal: AbortSignal): Promise<Identity>;
  list(signal: AbortSignal, nextToken?: string): Promise<{ secrets: SecretSummary[]; nextToken?: string }>;
  describe(arn: string, signal: AbortSignal): Promise<SecretMetadata>;
  value(arn: string, signal: AbortSignal): Promise<SecretValue>;
  create(input: CreateSecretInput, signal: AbortSignal): Promise<SecretSummary>;
  update(arn: string, value: SecretWriteValue, requestToken: string, signal: AbortSignal): Promise<void>;
  scheduleDeletion(arn: string, recoveryDays: number, signal: AbortSignal): Promise<void>;
  checkCopy(arn: string, name: string, signal: AbortSignal): Promise<void>;
  copySecret(arn: string, name: string, requestToken: string, signal: AbortSignal): Promise<{ secret: SecretSummary; sourceVersionId: string }>;
  checkRenameSource(arn: string, sourceVersionId: string, signal: AbortSignal): Promise<void>;
  destroy(): void;
}

export type ApiFactory = (credentials: Credentials, region: string) => SecretsApi;
