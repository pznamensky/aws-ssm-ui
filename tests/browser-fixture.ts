// Development-only browser fixture. Never included in the production entry.
// It runs the real AWS SDK against synthetic fetch responses, without AWS traffic.
import '../src/styles.css';

const nativeFetch = window.fetch.bind(window);
const account = '123456789012';
const arn = (region: string, name: string) => `arn:aws:secretsmanager:${region}:${account}:secret:${name}-AbCdEf`;
const daysAgo = (days: number) => (Math.floor(Date.now() / 86_400_000) - days) * 86_400;
const samples = [
  { Name: 'dev/api/database', CreatedDate: daysAgo(180), LastChangedDate: daysAgo(14), LastAccessedDate: daysAgo(3) },
  { Name: 'dev/payments/webhook', CreatedDate: daysAgo(5), LastChangedDate: daysAgo(5) },
  { Name: 'prod/api/database', CreatedDate: daysAgo(440), LastChangedDate: daysAgo(28), LastAccessedDate: daysAgo(90) },
  { Name: 'prod/observability/token', CreatedDate: daysAgo(300), LastChangedDate: daysAgo(7), LastAccessedDate: daysAgo(210) },
];
const slowConnection = new URLSearchParams(window.location.search).has('slow');

interface FixtureSecret {
  ARN: string;
  Name: string;
  Description: string;
  CreatedDate: number;
  LastChangedDate: number;
  LastAccessedDate?: number;
  SecretString?: string;
  SecretBinary?: string;
  VersionId: string;
  Tags?: { Key: string; Value: string }[];
  DeletionDate?: number;
}

const regions = new Map<string, Map<string, FixtureSecret>>();

function secretsIn(region: string): Map<string, FixtureSecret> {
  let secrets = regions.get(region);
  if (!secrets) {
    secrets = new Map(samples.map((sample) => [arn(region, sample.Name), {
      ...sample,
      ARN: arn(region, sample.Name),
      Description: sample.Name.startsWith('prod/') ? 'Production · access restricted' : 'Development environment',
      SecretString: JSON.stringify({ username: 'synthetic-user', password: 'example-only', host: '<img src=x onerror=alert(1)>' }),
      VersionId: 'synthetic-version',
      Tags: [{ Key: 'environment', Value: 'synthetic' }],
    }]));
    regions.set(region, secrets);
  }
  return secrets;
}

function summary({ ARN, Name, Description, CreatedDate, LastChangedDate, LastAccessedDate }: FixtureSecret) {
  return { ARN, Name, Description, CreatedDate, LastChangedDate, LastAccessedDate };
}

window.fetch = async (input, init) => {
  const request = new Request(input, init);
  const hostname = new URL(request.url).hostname;
  if (!hostname.endsWith('.amazonaws.com')) return nativeFetch(input, init);
  if (request.cache !== 'no-store' || request.credentials !== 'omit' || !request.headers.get('authorization')?.startsWith('AWS4-HMAC-SHA256 ')) throw new Error('Unsafe SDK request in browser fixture');
  if (slowConnection) await new Promise<void>((resolve) => setTimeout(resolve, 3000));
  if (request.signal.aborted) throw new DOMException('Synthetic request aborted', 'AbortError');
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/x-amz-json-1.1' } });
  const error = (__type: string) => json({ __type }, 400);
  const [service, region] = hostname.split('.');
  if (service === 'sts') {
    return new Response(`<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><GetCallerIdentityResult><Arn>arn:aws:sts::${account}:assumed-role/AWSReservedSSO_TestRole_0123456789abcdef/synthetic</Arn><UserId>AROASYNTHETIC:synthetic</UserId><Account>${account}</Account></GetCallerIdentityResult><ResponseMetadata><RequestId>synthetic-request</RequestId></ResponseMetadata></GetCallerIdentityResponse>`, { headers: { 'Content-Type': 'text/xml' } });
  }
  const body = JSON.parse(await request.text());
  const operation = request.headers.get('x-amz-target')?.split('.').pop();
  const secrets = secretsIn(region);
  if (operation === 'ListSecrets') {
    const available = [...secrets.values()].filter((secret) => !secret.DeletionDate);
    const offset = Number(body.NextToken ?? 0);
    const nextOffset = offset + 3;
    return json({ SecretList: available.slice(offset, nextOffset).map(summary), NextToken: available.length > nextOffset ? String(nextOffset) : undefined });
  }
  const now = Date.now() / 1000;
  if (operation === 'CreateSecret') {
    const ARN = arn(region, body.Name);
    if (secrets.has(ARN)) return error('ResourceExistsException');
    const secret = {
      ARN, Name: body.Name, Description: body.Description ?? '', CreatedDate: now, LastChangedDate: now,
      SecretString: body.SecretString, SecretBinary: body.SecretBinary, VersionId: body.ClientRequestToken,
      Tags: body.Tags,
    };
    secrets.set(ARN, secret);
    return json({ ARN, Name: secret.Name, VersionId: secret.VersionId });
  }
  const secret = secrets.get(body.SecretId) ?? [...secrets.values()].find(({ Name }) => Name === body.SecretId);
  if (!secret) return error('ResourceNotFoundException');
  if (operation === 'DescribeSecret') {
    return json({
      ...summary(secret), DeletedDate: secret.DeletionDate,
      RotationEnabled: false, Tags: secret.Tags, VersionIdsToStages: { [secret.VersionId]: ['AWSCURRENT'] },
    });
  }
  if (secret.Name.startsWith('prod/')) return error('AccessDeniedException');
  if (secret.DeletionDate) return error('InvalidRequestException');
  if (operation === 'GetResourcePolicy') return json({ ARN: secret.ARN, Name: secret.Name });
  if (operation === 'GetSecretValue') {
    secret.LastAccessedDate = daysAgo(0);
    return json({ ARN: secret.ARN, Name: secret.Name, SecretString: secret.SecretString, SecretBinary: secret.SecretBinary, VersionId: secret.VersionId, VersionStages: ['AWSCURRENT'] });
  }
  if (operation === 'PutSecretValue') {
    secret.SecretString = body.SecretString;
    secret.SecretBinary = body.SecretBinary;
    secret.VersionId = body.ClientRequestToken;
    secret.LastChangedDate = now;
    return json({ ARN: secret.ARN, Name: secret.Name, VersionId: secret.VersionId, VersionStages: ['AWSCURRENT'] });
  }
  if (operation === 'DeleteSecret') {
    const recoveryDays = body.RecoveryWindowInDays;
    if (!Number.isInteger(recoveryDays) || recoveryDays < 7 || recoveryDays > 30 || body.ForceDeleteWithoutRecovery) {
      throw new Error('Unsafe deletion request in browser fixture');
    }
    secret.DeletionDate = now + recoveryDays * 86400;
    return json({ ARN: secret.ARN, Name: secret.Name, DeletionDate: secret.DeletionDate });
  }
  throw new Error('Unexpected operation in browser fixture');
};

await import('../src/main');
