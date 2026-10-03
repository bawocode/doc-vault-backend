import { mergeSettings } from './settings.js';

describe('mergeSettings', () => {
  it('updates only the provided notification flags', () => {
    expect(
      mergeSettings(
        { notifications: { documentReady: true, researchFinished: true } },
        { notifications: { researchFinished: false } },
      ),
    ).toEqual({
      notifications: { documentReady: true, researchFinished: false },
    });
  });
  it('ignores unknown keys smuggled into the patch', () => {
    const patch = { notifications: { documentReady: false, admin: true } } as never;
    expect(mergeSettings({}, patch)).toEqual({ notifications: { documentReady: false } });
  });
  it('is a no-op without notifications', () => {
    expect(mergeSettings({ notifications: { documentReady: true } }, {})).toEqual({
      notifications: { documentReady: true },
    });
  });
});
