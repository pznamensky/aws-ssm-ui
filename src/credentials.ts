import type { Credentials } from './types';

export function validateCredentials(input: Credentials): Credentials {
  const credentials = {
    accessKeyId: input.accessKeyId.trim(),
    secretAccessKey: input.secretAccessKey.trim(),
    sessionToken: input.sessionToken?.trim() || undefined,
    expiration: input.expiration,
  };
  if (!/^(?:AKIA|ASIA)[A-Z0-9]{16}$/.test(credentials.accessKeyId)) {
    throw new Error('Enter a valid AWS access key ID starting with AKIA or ASIA.');
  }
  if (!/^[A-Za-z0-9/+=]{40}$/.test(credentials.secretAccessKey)) {
    throw new Error('Enter a valid 40-character AWS secret access key.');
  }
  if (credentials.accessKeyId.startsWith('ASIA') && !credentials.sessionToken) {
    throw new Error('Enter the session token for these temporary AWS credentials.');
  }
  if (credentials.sessionToken && /\s/.test(credentials.sessionToken)) {
    throw new Error('Enter the session token without spaces or line breaks.');
  }
  if (credentials.expiration && (!Number.isFinite(credentials.expiration.getTime()) || credentials.expiration.getTime() <= Date.now())) {
    throw new Error('The session expiration is invalid or has already expired.');
  }
  return credentials;
}

export function parseCredentials(text: string): Credentials {
  if (text.length > 20_000) throw new Error('The credentials block is too long.');
  let input: Credentials;
  if (text.trim().startsWith('{')) {
    let parsed: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(text);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      parsed = value as Record<string, unknown>;
      const nested = parsed.Credentials ?? parsed.roleCredentials;
      if (nested && typeof nested === 'object' && !Array.isArray(nested)) parsed = nested as Record<string, unknown>;
    } catch {
      throw new Error('Could not read the credentials JSON.');
    }
    const field = (camel: string, pascal: string) => String(parsed[camel] ?? parsed[pascal] ?? '');
    const expiry = parsed.expiration ?? parsed.Expiration;
    input = {
      accessKeyId: field('accessKeyId', 'AccessKeyId'),
      secretAccessKey: field('secretAccessKey', 'SecretAccessKey'),
      sessionToken: field('sessionToken', 'SessionToken'),
      expiration: typeof expiry === 'number' || typeof expiry === 'string' ? new Date(expiry) : undefined,
    };
  } else {
    const fields: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
      const match = line.trim().match(/^(?:export\s+)?(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|AWS_CREDENTIAL_EXPIRATION|aws_access_key_id|aws_secret_access_key|aws_session_token)\s*=\s*(.+?)\s*$/);
      if (!match) continue;
      const key = match[1].toLowerCase();
      if (fields[key]) throw new Error('The credentials block contains duplicate fields.');
      let value = match[2];
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      fields[key] = value;
    }
    const expiry = fields.aws_credential_expiration;
    input = {
      accessKeyId: fields.aws_access_key_id ?? '',
      secretAccessKey: fields.aws_secret_access_key ?? '',
      sessionToken: fields.aws_session_token,
      expiration: expiry === undefined ? undefined : new Date(expiry),
    };
  }
  return validateCredentials(input);
}
