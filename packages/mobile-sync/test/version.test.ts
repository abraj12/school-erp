import { isSupportedVersion } from '../src/index.js';

describe('the forced-upgrade check', () => {
  test.each([
    ['1.0.0', '1.0.0', true],
    ['1.2.0', '1.0.0', true],
    ['1.0.1', '1.0.0', true],
    ['2.0.0', '1.9.9', true],
    ['0.9.9', '1.0.0', false],
    ['1.0.0', '1.0.1', false],
    ['1.9.0', '1.10.0', false],
    ['1.10.0', '1.9.0', true],
  ])('%s against a minimum of %s is supported: %s', (current, minimum, expected) => {
    expect(isSupportedVersion(current, minimum)).toBe(expected);
  });

  test('a version that cannot be read is not locked out: only a clear answer blocks the app', () => {
    expect(isSupportedVersion('dev', '1.0.0')).toBe(true);
    expect(isSupportedVersion('1.0.0', 'soon')).toBe(true);
  });
});
