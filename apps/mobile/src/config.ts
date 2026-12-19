import Constants from 'expo-constants';

/**
 * Where the school's server is. On an Android emulator the computer running the server is 10.0.2.2.
 * On a real phone, set EXPO_PUBLIC_API_URL to the computer's address on the same network (or the school's own address).
 */
export const API_URL = `${(process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:4000').replace(/\/$/, '')}/api/v1`;
export const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';
