import { Logger } from '@nestjs/common';

export interface OutgoingMessage {
  channel: 'EMAIL' | 'SMS' | 'PUSH';
  to: string;
  subject?: string;
  text: string;
  /** Passed to the provider where it supports one, so a retried job does not send twice. */
  idempotencyKey?: string;
}

export interface Messenger {
  /** Resolves with the provider's message id, or null. Throws if the message was not accepted. */
  send(message: OutgoingMessage): Promise<{ id: string | null }>;
}

export const MESSENGER = Symbol('Messenger');

/** Retrying will not help until someone configures a provider for this channel. */
export class ChannelNotConfiguredError extends Error {
  constructor(channel: string) {
    super(`No provider is configured for ${channel}.`);
  }
}

/** Test double and non-production sink: nothing leaves the process. */
export class CaptureMessenger implements Messenger {
  readonly sent: OutgoingMessage[] = [];
  constructor(private readonly print = false) {}

  async send(message: OutgoingMessage) {
    this.sent.push(message);
    if (this.sent.length > 500) this.sent.shift();
    if (this.print) new Logger('CaptureMessenger').log(`[not sent] ${message.channel} to ${message.to}: ${message.text}`);
    return { id: null };
  }
}
