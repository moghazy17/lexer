export interface SettingRow { value: string }

/** Reads a numeric setting. A missing or malformed one is a deployment mistake, so it throws. */
export function numberSetting(key: string, row: SettingRow | undefined): number {
  if (!row) throw new Error(`missing setting: ${key}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) throw new Error(`setting ${key} must be a JSON number`);
  return parsed;
}
