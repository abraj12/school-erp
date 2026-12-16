import { errors } from '../../../common/errors.js';

const COMMON = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd', 'qwerty123', 'qwertyuiop',
  '12345678', '123456789', '1234567890', '1234567891', 'iloveyou', 'iloveyou123', 'welcome123', 'school123',
  'admin1234', 'administrator', 'abcd1234', 'abc123456', 'qwerty12345', 'letmein123', '1q2w3e4r5t',
  '0987654321', 'india12345', 'teacher123', 'student123', 'principal123', 'football123', 'sunshine123',
]);

export function assertPasswordAllowed(password: string, roleKeys: string[]): void {
  const familyOnly = roleKeys.length > 0 && roleKeys.every((r) => r === 'PARENT' || r === 'STUDENT');
  const min = familyOnly ? 8 : 10;
  if (password.length < min) {
    throw errors.rule('WEAK_PASSWORD', `Use at least ${min} characters.`);
  }
  if (COMMON.has(password.toLowerCase()) || /^(.)\1+$/.test(password)) {
    throw errors.rule('WEAK_PASSWORD', 'That password is too easy to guess. Try a short phrase instead.');
  }
}
