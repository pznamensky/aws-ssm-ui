export const REGIONS = [
  ['af-south-1', 'Cape Town'],
  ['ap-east-1', 'Hong Kong'],
  ['ap-east-2', 'Taipei'],
  ['ap-northeast-1', 'Tokyo'],
  ['ap-northeast-2', 'Seoul'],
  ['ap-northeast-3', 'Osaka'],
  ['ap-south-1', 'Mumbai'],
  ['ap-south-2', 'Hyderabad'],
  ['ap-southeast-1', 'Singapore'],
  ['ap-southeast-2', 'Sydney'],
  ['ap-southeast-3', 'Jakarta'],
  ['ap-southeast-4', 'Melbourne'],
  ['ap-southeast-5', 'Malaysia'],
  ['ap-southeast-6', 'New Zealand'],
  ['ap-southeast-7', 'Thailand'],
  ['ca-central-1', 'Canada (Central)'],
  ['ca-west-1', 'Calgary'],
  ['eu-central-1', 'Frankfurt'],
  ['eu-central-2', 'Zurich'],
  ['eu-north-1', 'Stockholm'],
  ['eu-south-1', 'Milan'],
  ['eu-south-2', 'Spain'],
  ['eu-west-1', 'Ireland'],
  ['eu-west-2', 'London'],
  ['eu-west-3', 'Paris'],
  ['il-central-1', 'Tel Aviv'],
  ['me-central-1', 'UAE'],
  ['me-south-1', 'Bahrain'],
  ['mx-central-1', 'Mexico (Central)'],
  ['sa-east-1', 'São Paulo'],
  ['us-east-1', 'N. Virginia'],
  ['us-east-2', 'Ohio'],
  ['us-west-1', 'N. California'],
  ['us-west-2', 'Oregon'],
] as const;

export const DEFAULT_REGION = 'eu-west-1';
export const REGION_STORAGE_KEY = 'secretspace.region';
export const AUTO_REVEAL_STORAGE_KEY = 'secretspace.autoReveal';
export const DELETION_RECOVERY_DAYS = { min: 7, max: 30, default: 7 } as const;

export function isRegion(value: string): boolean {
  return REGIONS.some(([region]) => region === value);
}

export function savedRegion(): string {
  try {
    const region = localStorage.getItem(REGION_STORAGE_KEY);
    return region && isRegion(region) ? region : DEFAULT_REGION;
  } catch {
    return DEFAULT_REGION;
  }
}

export function saveRegion(region: string): void {
  if (!isRegion(region)) return;
  try {
    localStorage.setItem(REGION_STORAGE_KEY, region);
  } catch {
    // The app also works when browser storage is disabled.
  }
}

export function savedAutoReveal(): boolean {
  try {
    return localStorage.getItem(AUTO_REVEAL_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveAutoReveal(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_REVEAL_STORAGE_KEY, String(enabled));
  } catch {
    // The app also works when browser storage is disabled.
  }
}
