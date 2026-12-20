import type { SecretSummary } from './types';

export interface SecretFolder {
  name: string;
  path: string;
  folders: Map<string, SecretFolder>;
  secrets: SecretSummary[];
  count: number;
}

export function buildSecretTree(secrets: SecretSummary[]): SecretFolder {
  const root: SecretFolder = { name: '', path: '', folders: new Map(), secrets: [], count: secrets.length };
  for (const secret of secrets) {
    let parent = root;
    // Preserve empty segments: /api/key, api/key and api//key are distinct names.
    for (const segment of secret.name.split('/').slice(0, -1)) {
      let folder = parent.folders.get(segment);
      if (!folder) {
        folder = { name: segment, path: `${parent.path}${segment}/`, folders: new Map(), secrets: [], count: 0 };
        parent.folders.set(segment, folder);
      }
      folder.count++;
      parent = folder;
    }
    parent.secrets.push(secret);
  }
  return root;
}
