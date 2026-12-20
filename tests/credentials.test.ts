import { describe, expect, it } from 'vitest';
import { parseCredentials, validateCredentials } from '../src/credentials';
import { accessKeys, credentials } from './helpers';

describe('credential input', () => {
  it('accepts the AWS portal export format without executing commands', () => {
    const text = `export AWS_ACCESS_KEY_ID="${credentials.accessKeyId}"\nexport AWS_SECRET_ACCESS_KEY='${credentials.secretAccessKey}'\nexport AWS_SESSION_TOKEN=${credentials.sessionToken}\n$(this-is-never-executed)`;
    expect(parseCredentials(text)).toMatchObject(credentials);
  });
  it('accepts AWS profile and nested STS JSON formats', () => {
    expect(parseCredentials(`[default]\naws_access_key_id = ${credentials.accessKeyId}\naws_secret_access_key = ${credentials.secretAccessKey}\naws_session_token = ${credentials.sessionToken}`)).toMatchObject(credentials);
    expect(parseCredentials(JSON.stringify({ Credentials: { AccessKeyId: credentials.accessKeyId, SecretAccessKey: credentials.secretAccessKey, SessionToken: credentials.sessionToken } }))).toMatchObject(credentials);
  });
  it('accepts IAM access keys without a session token', () => {
    expect(validateCredentials(accessKeys)).toEqual(accessKeys);
    expect(validateCredentials({ ...accessKeys, sessionToken: ' ' }).sessionToken).toBeUndefined();
    expect(parseCredentials(`export AWS_ACCESS_KEY_ID=${accessKeys.accessKeyId}\nexport AWS_SECRET_ACCESS_KEY=${accessKeys.secretAccessKey}`)).toEqual(accessKeys);
    expect(parseCredentials(`[default]\naws_access_key_id = ${accessKeys.accessKeyId}\naws_secret_access_key = ${accessKeys.secretAccessKey}`)).toEqual(accessKeys);
    expect(parseCredentials(JSON.stringify({ AccessKeyId: accessKeys.accessKeyId, SecretAccessKey: accessKeys.secretAccessKey }))).toEqual(accessKeys);
  });
  it('requires a session token for temporary keys', () => {
    expect(() => validateCredentials({ ...credentials, sessionToken: '' })).toThrow('session token');
    expect(() => parseCredentials(JSON.stringify({ ...credentials, sessionToken: undefined }))).toThrow('session token');
  });
  it('rejects expired credentials and duplicate fields', () => {
    expect(() => validateCredentials({ ...credentials, expiration: new Date(0) })).toThrow('expired');
    expect(() => parseCredentials('AWS_SESSION_TOKEN=first\nAWS_SESSION_TOKEN=second')).toThrow('duplicate');
  });
  it('does not echo malformed or oversized credential blocks in errors', () => {
    expect(() => parseCredentials('{private-secret')).toThrow('Could not read the credentials JSON');
    expect(() => parseCredentials('private-secret'.repeat(2000))).toThrow('too long');
  });
});
