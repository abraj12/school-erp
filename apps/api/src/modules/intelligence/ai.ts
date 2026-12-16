/**
 * The seam for a language-model provider. None is wired up: the school has not chosen one (OD-07),
 * and no child's data may go to an outside service until it has. The default refuses everything.
 */
export interface AiProvider {
  configured: boolean;
  complete(prompt: string): Promise<string>;
}
export const AI_PROVIDER = Symbol('AiProvider');

export function disabledProvider(): AiProvider {
  return {
    configured: false,
    complete: () => Promise.reject(new Error('No AI provider is configured.')),
  };
}
