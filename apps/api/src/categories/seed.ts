import type { CategoryColor } from '../db/schema/index.js';

/** Sample categories created at sign-up (LIB-3, SCR-p9: "Sample categories above are yours to rename or remove"). */
export const SAMPLE_CATEGORIES: ReadonlyArray<{ name: string; colorKey: CategoryColor; iconKey: string }> = [
  { name: 'Work', colorKey: 'work', iconKey: 'briefcase' },
  { name: 'Finance', colorKey: 'finance', iconKey: 'wallet' },
  { name: 'Personal', colorKey: 'personal', iconKey: 'person' },
  { name: 'Manuals', colorKey: 'manuals', iconKey: 'book' },
];
