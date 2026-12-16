export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const errors = {
  unauthenticated: () => new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue.'),
  invalidCredentials: () =>
    new AppError(401, 'INVALID_CREDENTIALS', 'Those details did not match. Check them and try again.'),
  forbidden: () => new AppError(403, 'FORBIDDEN', 'You do not have permission to do this.'),
  notFound: () => new AppError(404, 'NOT_FOUND', 'This record does not exist.'),
  conflict: (code: string, message: string) => new AppError(409, code, message),
  rule: (code: string, message: string, details?: unknown) => new AppError(422, code, message, details),
  rateLimited: () => new AppError(429, 'RATE_LIMITED', 'Too many attempts. Wait a while and try again.'),
  unavailable: (code: string, message: string) => new AppError(503, code, message),
};
