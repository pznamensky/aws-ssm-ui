import { afterEach, expect, it, vi } from 'vitest';
import { createAwsApi } from '../src/aws';
import { accessKeys, credentials, secret } from './helpers';

const account = '123456789012';
const region = 'eu-west-1';

afterEach(() => vi.unstubAllGlobals());

it.each([
  {
    label: 'an IAM access key pair',
    awsCredentials: accessKeys,
    arn: `arn:aws:iam::${account}:user/team/secret-reader_0123456789abcdef`,
    name: 'secret-reader_0123456789abcdef',
  },
  {
    label: 'temporary role credentials',
    awsCredentials: credentials,
    arn: `arn:aws:sts::${account}:assumed-role/AWSReservedSSO_ReadOnly_0123456789abcdef/test`,
    name: 'ReadOnly',
  },
])('signs requests with $label and identifies the caller', async ({ awsCredentials, arn, name }) => {
  const requests: Request[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    if (new URL(request.url).hostname === `sts.${region}.amazonaws.com`) {
      return new Response(`<GetCallerIdentityResponse><GetCallerIdentityResult><Arn>${arn}</Arn><Account>${account}</Account></GetCallerIdentityResult></GetCallerIdentityResponse>`, {
        headers: { 'Content-Type': 'text/xml' },
      });
    }
    return new Response(JSON.stringify({ SecretList: [] }), {
      headers: { 'Content-Type': 'application/x-amz-json-1.1' },
    });
  });

  const api = createAwsApi(awsCredentials, region);
  const { signal } = new AbortController();
  try {
    await expect(api.identity(signal)).resolves.toEqual({ account, arn, name });
    await expect(api.list(signal)).resolves.toMatchObject({ secrets: [] });
  } finally {
    api.destroy();
  }

  expect(requests.map((request) => new URL(request.url).hostname)).toEqual([
    `sts.${region}.amazonaws.com`,
    `secretsmanager.${region}.amazonaws.com`,
  ]);
  for (const request of requests) {
    expect(request.headers.get('authorization')).toContain(`AWS4-HMAC-SHA256 Credential=${awsCredentials.accessKeyId}/`);
    expect(request.headers.get('x-amz-security-token')).toBe('sessionToken' in awsCredentials ? awsCredentials.sessionToken : null);
    expect(request.cache).toBe('no-store');
    expect(request.credentials).toBe('omit');
  }
});

it('sends signed write requests with the right value fields and a deletion recovery window', async () => {
  const requests: { target: string | null; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    expect(new URL(request.url).hostname).toBe(`secretsmanager.${region}.amazonaws.com`);
    expect(request.headers.get('authorization')).toContain(`AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/`);
    expect(request.headers.get('x-amz-security-token')).toBe(credentials.sessionToken);
    expect(request.cache).toBe('no-store');
    expect(request.credentials).toBe('omit');
    requests.push({ target: request.headers.get('x-amz-target'), body: await request.json() });
    return new Response(JSON.stringify({ ARN: secret.arn, Name: secret.name }), {
      headers: { 'Content-Type': 'application/x-amz-json-1.1' },
    });
  });

  const api = createAwsApi(credentials, region);
  const { signal } = new AbortController();
  const createToken = '1db31c89-0e05-4d07-82ab-319915e55fb2';
  const updateToken = '6b116124-0722-479b-82a1-e49167119f60';
  try {
    await expect(api.create({
      name: secret.name, description: secret.description, value: { kind: 'text', text: 'synthetic-value\n' }, requestToken: createToken,
    }, signal)).resolves.toEqual({ arn: secret.arn, name: secret.name, description: secret.description });
    await api.update(secret.arn, { kind: 'binary', text: 'AP+A' }, updateToken, signal);
    await api.scheduleDeletion(secret.arn, 14, signal);
  } finally {
    api.destroy();
  }

  expect(requests).toEqual([
    {
      target: 'secretsmanager.CreateSecret',
      body: { Name: secret.name, Description: secret.description, SecretString: 'synthetic-value\n', ClientRequestToken: createToken },
    },
    {
      target: 'secretsmanager.PutSecretValue',
      body: { SecretId: secret.arn, SecretBinary: 'AP+A', ClientRequestToken: updateToken },
    },
    {
      target: 'secretsmanager.DeleteSecret',
      body: { SecretId: secret.arn, RecoveryWindowInDays: 14 },
    },
  ]);
});

const destinationName = 'stage/api/example';
const destinationArn = secret.arn.replace(secret.name, destinationName);
const sourceVersion = '3c5b3e3a-6388-4a24-9548-ffe5590dfdc1';
const copyToken = '762c68aa-15fb-4f54-aaa7-56a15027ab42';
const sourceDescription = {
  ARN: secret.arn,
  Name: secret.name,
  Description: secret.description,
  KmsKeyId: 'synthetic-kms-key',
  Tags: [{ Key: 'application', Value: 'example' }],
  VersionIdsToStages: { [sourceVersion]: ['AWSCURRENT'], previous: ['AWSPREVIOUS'] },
};

function stubSecretRequests(respond: (operation: string, body: Record<string, unknown>) => unknown) {
  const requests: { operation: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const operation = request.headers.get('x-amz-target')?.replace('secretsmanager.', '') ?? '';
    const body = await request.json() as Record<string, unknown>;
    requests.push({ operation, body });
    const result = respond(operation, body);
    return new Response(JSON.stringify(result), {
      status: result && typeof result === 'object' && '__type' in result ? 400 : 200,
      headers: { 'Content-Type': 'application/x-amz-json-1.1' },
    });
  });
  return requests;
}

it('keeps dates distinct and handles missing fields in the list and details', async () => {
  const entry = {
    ARN: secret.arn, Name: secret.name, Description: secret.description,
    CreatedDate: 1788264000, LastChangedDate: 1790856000, LastAccessedDate: 1789516800,
  };
  const requests = stubSecretRequests((operation, body) => {
    if (operation === 'ListSecrets') {
      return { SecretList: [
        entry, { ARN: destinationArn }, { Name: destinationName }, { ARN: destinationArn, Name: destinationName },
      ] };
    }
    return body.SecretId === secret.arn ? entry : {};
  });
  const api = createAwsApi(credentials, region);
  const { signal } = new AbortController();
  const expected = {
    ...secret,
    createdAt: new Date(entry.CreatedDate * 1000),
    changedAt: new Date(entry.LastChangedDate * 1000),
    accessedAt: new Date(entry.LastAccessedDate * 1000),
  };
  try {
    const { secrets } = await api.list(signal);
    expect(secrets).toEqual([expected, { arn: destinationArn, name: destinationName, description: '' }]);
    await expect(api.describe(secret.arn, signal)).resolves.toMatchObject(expected);
    await expect(api.describe(destinationArn, signal)).resolves.toMatchObject({
      arn: destinationArn, name: destinationArn, description: '',
    });
  } finally {
    api.destroy();
  }
  expect(requests.map(({ operation }) => operation)).toEqual(['ListSecrets', 'DescribeSecret', 'DescribeSecret']);
});

it.each([
  { SecretString: 'synthetic value with a trailing newline\n' },
  { SecretBinary: 'AP+A' },
])('copies the current value and metadata under the new name (%j)', async (value) => {
  const requests = stubSecretRequests((operation, body) => {
    if (operation === 'DescribeSecret') {
      return body.SecretId === secret.arn ? sourceDescription : { __type: 'ResourceNotFoundException' };
    }
    if (operation === 'GetResourcePolicy') return {};
    if (operation === 'GetSecretValue') return { ARN: secret.arn, VersionId: sourceVersion, ...value };
    if (operation === 'CreateSecret') return { ARN: destinationArn, Name: destinationName, VersionId: copyToken };
    throw new Error('Unexpected Secrets Manager operation');
  });
  const api = createAwsApi(credentials, region);
  const { signal } = new AbortController();
  try {
    await api.checkCopy(secret.arn, destinationName, signal);
    expect(requests.map(({ operation }) => operation)).toEqual(['DescribeSecret', 'GetResourcePolicy', 'DescribeSecret']);
    await expect(api.copySecret(secret.arn, destinationName, copyToken, signal)).resolves.toEqual({
      secret: { arn: destinationArn, name: destinationName, description: secret.description },
      sourceVersionId: sourceVersion,
    });
    await api.checkRenameSource(secret.arn, sourceVersion, signal);
  } finally {
    api.destroy();
  }
  expect(requests.slice(2)).toEqual([
    { operation: 'DescribeSecret', body: { SecretId: destinationName } },
    { operation: 'DescribeSecret', body: { SecretId: secret.arn } },
    { operation: 'GetResourcePolicy', body: { SecretId: secret.arn } },
    { operation: 'GetSecretValue', body: { SecretId: secret.arn, VersionStage: 'AWSCURRENT' } },
    {
      operation: 'CreateSecret',
      body: {
        Name: destinationName, Description: sourceDescription.Description, KmsKeyId: sourceDescription.KmsKeyId,
        Tags: sourceDescription.Tags, ClientRequestToken: copyToken, ...value,
      },
    },
    { operation: 'DescribeSecret', body: { SecretId: secret.arn } },
    { operation: 'GetResourcePolicy', body: { SecretId: secret.arn } },
  ]);
});

it.each([
  { fields: { OwningService: 'rds' }, policy: {}, error: 'CopyUnsupportedSecret' },
  { fields: { RotationEnabled: true }, policy: {}, error: 'CopyUnsupportedSecret' },
  { fields: { PrimaryRegion: 'eu-central-1' }, policy: {}, error: 'CopyUnsupportedSecret' },
  { fields: { ReplicationStatus: [{ Region: 'us-east-1' }] }, policy: {}, error: 'CopyUnsupportedSecret' },
  { fields: { VersionIdsToStages: { [sourceVersion]: ['AWSCURRENT', 'custom'] } }, policy: {}, error: 'CopyUnsupportedSecret' },
  { fields: {}, policy: { ResourcePolicy: '{"Statement":[]}' }, error: 'CopyUnsupportedSecret' },
  { fields: {}, policy: { __type: 'AccessDeniedException' }, error: 'AccessDeniedException' },
])('stops copy preflight on incompatible source settings (%j)', async ({ fields, policy, error }) => {
  const requests = stubSecretRequests((operation) => operation === 'DescribeSecret' ? { ...sourceDescription, ...fields } : policy);
  const api = createAwsApi(credentials, region);
  try {
    await expect(api.checkCopy(secret.arn, destinationName, new AbortController().signal)).rejects.toHaveProperty('name', error);
  } finally {
    api.destroy();
  }
  expect(requests.every(({ operation, body }) => operation !== 'GetSecretValue' && body.SecretId === secret.arn)).toBe(true);
});

it('rejects a destination that is scheduled for deletion', async () => {
  const requests = stubSecretRequests((operation, body) => {
    if (operation === 'GetResourcePolicy') return {};
    return body.SecretId === secret.arn ? sourceDescription : {
      ARN: destinationArn, Name: destinationName, DeletedDate: 1790856000,
    };
  });
  const api = createAwsApi(credentials, region);
  try {
    await expect(api.checkCopy(secret.arn, destinationName, new AbortController().signal)).rejects.toHaveProperty('name', 'ResourceExistsException');
  } finally {
    api.destroy();
  }
  expect(requests.at(-1)).toEqual({ operation: 'DescribeSecret', body: { SecretId: destinationName } });
});

it('reports a name conflict that arises after copy preflight', async () => {
  const requests = stubSecretRequests((operation, body) => {
    if (operation === 'DescribeSecret') {
      return body.SecretId === secret.arn ? sourceDescription : { __type: 'ResourceNotFoundException' };
    }
    if (operation === 'GetResourcePolicy') return {};
    if (operation === 'GetSecretValue') return { ARN: secret.arn, VersionId: sourceVersion, SecretString: 'synthetic-value' };
    if (operation === 'CreateSecret') return { __type: 'ResourceExistsException' };
    throw new Error('Unexpected Secrets Manager operation');
  });
  const api = createAwsApi(credentials, region);
  const { signal } = new AbortController();
  try {
    await api.checkCopy(secret.arn, destinationName, signal);
    await expect(api.copySecret(secret.arn, destinationName, copyToken, signal))
      .rejects.toHaveProperty('name', 'ResourceExistsException');
  } finally {
    api.destroy();
  }
  expect(requests.slice(-2).map(({ operation }) => operation)).toEqual(['GetSecretValue', 'CreateSecret']);
});

it('does not create a destination from a source version that changed during the read', async () => {
  const requests = stubSecretRequests((operation) => {
    if (operation === 'DescribeSecret') return sourceDescription;
    if (operation === 'GetResourcePolicy') return {};
    return { ARN: secret.arn, VersionId: 'a-different-version', SecretString: 'synthetic-value' };
  });
  const api = createAwsApi(credentials, region);
  try {
    await expect(api.copySecret(secret.arn, destinationName, copyToken, new AbortController().signal))
      .rejects.toHaveProperty('name', 'CopySourceChanged');
  } finally {
    api.destroy();
  }
  expect(requests.map(({ operation }) => operation)).toEqual(['DescribeSecret', 'GetResourcePolicy', 'GetSecretValue']);
});
