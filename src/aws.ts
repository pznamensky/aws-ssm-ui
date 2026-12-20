import {
  CreateSecretCommand,
  DeleteSecretCommand,
  DescribeSecretCommand,
  type DescribeSecretResponse,
  GetResourcePolicyCommand,
  GetSecretValueCommand,
  ListSecretsCommand,
  PutSecretValueCommand,
  type SecretListEntry,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { FetchHttpHandler } from '@smithy/fetch-http-handler';
import type { ApiFactory, SecretSummary, SecretWriteValue } from './types';

const requestHandler = () => new FetchHttpHandler({
  requestTimeout: 20_000,
  requestInit: () => ({ cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' }),
});

function summaryFields(item: SecretListEntry | DescribeSecretResponse) {
  return {
    description: item.Description ?? '',
    createdAt: item.CreatedDate,
    changedAt: item.LastChangedDate,
    accessedAt: item.LastAccessedDate,
  };
}

function secretPayload(value: SecretWriteValue) {
  if (value.kind === 'text') return { SecretString: value.text };
  return { SecretBinary: Uint8Array.from(atob(value.text), (byte) => byte.charCodeAt(0)) };
}

function copyError(name: string): Error {
  return Object.assign(new Error(name), { name });
}

export const createAwsApi: ApiFactory = (credentials, region) => {
  const sts = new STSClient({ region, credentials, maxAttempts: 2, requestHandler: requestHandler() });
  const secrets = new SecretsManagerClient({ region, credentials, maxAttempts: 2, requestHandler: requestHandler() });

  async function describeCopySource(arn: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const source = await secrets.send(new DescribeSecretCommand({ SecretId: arn }), { abortSignal: signal });
    if (source.ARN !== arn || !source.Name) throw copyError('CopySourceChanged');
    if (source.DeletedDate) throw copyError('CopySourceUnavailable');

    const versions = Object.entries(source.VersionIdsToStages ?? {});
    const taggedByAws = source.Tags?.some((tag) => tag.Key?.startsWith('aws:'));
    if (
      source.OwningService || source.Type || taggedByAws ||
      source.RotationEnabled || source.RotationLambdaARN || source.RotationRules ||
      source.ExternalSecretRotationRoleArn || source.ExternalSecretRotationMetadata?.length ||
      (source.PrimaryRegion && source.PrimaryRegion !== region) || source.ReplicationStatus?.length ||
      versions.some(([, stages]) => stages.some((stage) => stage !== 'AWSCURRENT' && stage !== 'AWSPREVIOUS'))
    ) {
      throw copyError('CopyUnsupportedSecret');
    }
    const versionId = versions.find(([, stages]) => stages.includes('AWSCURRENT'))?.[0];
    if (!versionId) throw copyError('CopySourceUnavailable');

    signal.throwIfAborted();
    const policy = await secrets.send(new GetResourcePolicyCommand({ SecretId: arn }), { abortSignal: signal });
    if (policy.ResourcePolicy) throw copyError('CopyUnsupportedSecret');
    return { source, versionId };
  }

  return {
    async identity(signal) {
      const result = await sts.send(new GetCallerIdentityCommand({}), { abortSignal: signal });
      if (!result.Account || !result.Arn) throw new Error('InvalidIdentity');
      const role = result.Arn.match(/^arn:[^:]+:sts::[^:]+:assumed-role\/(.+)\/[^/]+$/)?.[1];
      const name = role?.replace(/^AWSReservedSSO_(.+)_[a-fA-F0-9]{16}$/, '$1')
        ?? (result.Arn.split(/[:/]/).at(-1) || result.Arn);
      return { account: result.Account, arn: result.Arn, name };
    },
    async list(signal, nextToken) {
      const result = await secrets.send(new ListSecretsCommand({ MaxResults: 50, NextToken: nextToken }), { abortSignal: signal });
      const items: SecretSummary[] = [];
      for (const item of result.SecretList ?? []) {
        if (item.ARN && item.Name) items.push({ arn: item.ARN, name: item.Name, ...summaryFields(item) });
      }
      return { secrets: items, nextToken: result.NextToken };
    },
    async describe(arn, signal) {
      const result = await secrets.send(new DescribeSecretCommand({ SecretId: arn }), { abortSignal: signal });
      return {
        arn: result.ARN ?? arn,
        name: result.Name ?? arn,
        ...summaryFields(result),
        deletedAt: result.DeletedDate,
        kmsKeyId: result.KmsKeyId,
        primaryRegion: result.PrimaryRegion,
        rotationEnabled: result.RotationEnabled,
        tags: (result.Tags ?? []).map((tag) => ({ key: tag.Key ?? '', value: tag.Value ?? '' })),
      };
    },
    async value(arn, signal) {
      const result = await secrets.send(new GetSecretValueCommand({ SecretId: arn, VersionStage: 'AWSCURRENT' }), { abortSignal: signal });
      let text = result.SecretString;
      const binary = result.SecretBinary;
      if (text === undefined && binary !== undefined) {
        let bytes = '';
        for (const byte of binary) bytes += String.fromCharCode(byte);
        text = btoa(bytes);
      }
      if (text === undefined) throw new Error('MissingSecretValue');
      return { text, kind: binary !== undefined && result.SecretString === undefined ? 'binary' : 'text', versionId: result.VersionId, stages: result.VersionStages ?? [] };
    },
    async create({ name, description, value, requestToken }, signal) {
      const result = await secrets.send(new CreateSecretCommand({
        Name: name,
        Description: description || undefined,
        ClientRequestToken: requestToken,
        ...secretPayload(value),
      }), { abortSignal: signal });
      if (!result.ARN) throw new Error('MissingSecretArn');
      return { arn: result.ARN, name: result.Name ?? name, description };
    },
    async update(arn, value, requestToken, signal) {
      await secrets.send(new PutSecretValueCommand({
        SecretId: arn,
        ClientRequestToken: requestToken,
        ...secretPayload(value),
      }), { abortSignal: signal });
    },
    async scheduleDeletion(arn, recoveryDays, signal) {
      await secrets.send(new DeleteSecretCommand({ SecretId: arn, RecoveryWindowInDays: recoveryDays }), { abortSignal: signal });
    },
    async checkCopy(sourceArn, destinationName, signal) {
      await describeCopySource(sourceArn, signal);
      signal.throwIfAborted();
      try {
        // A describe by name also detects a destination scheduled for deletion.
        await secrets.send(new DescribeSecretCommand({ SecretId: destinationName }), { abortSignal: signal });
      } catch (error) {
        if (error instanceof Error && error.name === 'ResourceNotFoundException') return;
        throw error;
      }
      throw copyError('ResourceExistsException');
    },
    async copySecret(sourceArn, destinationName, requestToken, signal) {
      const { source, versionId } = await describeCopySource(sourceArn, signal);
      signal.throwIfAborted();
      const value = await secrets.send(new GetSecretValueCommand({
        SecretId: sourceArn, VersionStage: 'AWSCURRENT',
      }), { abortSignal: signal });
      if (value.ARN !== sourceArn || value.VersionId !== versionId) throw copyError('CopySourceChanged');
      if (value.SecretString === undefined && value.SecretBinary === undefined) throw copyError('CopySourceUnavailable');

      signal.throwIfAborted();
      const result = await secrets.send(new CreateSecretCommand({
        Name: destinationName,
        Description: source.Description,
        KmsKeyId: source.KmsKeyId,
        Tags: source.Tags,
        ClientRequestToken: requestToken,
        SecretString: value.SecretString,
        SecretBinary: value.SecretBinary,
      }), { abortSignal: signal });
      if (!result.ARN || result.ARN === sourceArn || result.Name !== destinationName || result.VersionId !== requestToken) {
        throw copyError('CopyUnconfirmed');
      }
      return {
        secret: { arn: result.ARN, name: destinationName, description: source.Description ?? '' },
        sourceVersionId: versionId,
      };
    },
    async checkRenameSource(sourceArn, sourceVersionId, signal) {
      const { versionId } = await describeCopySource(sourceArn, signal);
      if (versionId !== sourceVersionId) throw copyError('CopySourceChanged');
    },
    destroy() { sts.destroy(); secrets.destroy(); },
  };
};
