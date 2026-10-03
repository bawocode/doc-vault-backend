import { resolveRequestId } from './request-id.middleware.js';

describe('resolveRequestId', () => {
  it('keeps a well-formed client id', () => {
    expect(resolveRequestId('01J9ZQ3K-app-1234')).toBe('01J9ZQ3K-app-1234');
  });
  it.each([undefined, '', 'short', 'has spaces in it ok', 'x'.repeat(65), 'inj\r\nX-Evil: 1'])(
    'replaces unusable id %p',
    (bad) => {
      expect(resolveRequestId(bad)).toMatch(/^[0-9a-f-]{36}$/);
    },
  );
});
