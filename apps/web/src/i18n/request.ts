import { getRequestConfig } from 'next-intl/server';

export default getRequestConfig(async () => ({
  locale: 'en-IN',
  timeZone: 'Asia/Kolkata',
  messages: (await import('../../messages/en-IN.json')).default,
}));
