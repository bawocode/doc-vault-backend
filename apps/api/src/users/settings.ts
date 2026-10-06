import type { UserSettings } from '../db/schema/index.js';

export interface SettingsPatch {
  notifications?: { documentReady?: boolean; researchFinished?: boolean; showTitles?: boolean };
}

/** Partial update of user settings: only known keys are copied; omitted keys keep their value. */
export function mergeSettings(current: UserSettings, patch: SettingsPatch): UserSettings {
  const n = patch.notifications;
  if (!n) return { ...current };
  return {
    ...current,
    notifications: {
      ...current.notifications,
      ...(n.documentReady !== undefined ? { documentReady: n.documentReady } : {}),
      ...(n.researchFinished !== undefined ? { researchFinished: n.researchFinished } : {}),
      ...(n.showTitles !== undefined ? { showTitles: n.showTitles } : {}),
    },
  };
}
