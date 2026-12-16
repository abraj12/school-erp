import { Resend } from 'resend';
import type { Config } from '../../../common/config.js';
import { CaptureMessenger, ChannelNotConfiguredError, type Messenger, type OutgoingMessage } from './messenger.js';

class ResendMessenger implements Messenger {
  private readonly client: Resend;
  constructor(
    apiKey: string,
    private readonly from: string,
    baseUrl: string | undefined,
  ) {
    this.client = new Resend(apiKey, baseUrl ? { baseUrl } : {});
  }

  async send(message: OutgoingMessage) {
    if (message.channel !== 'EMAIL') throw new ChannelNotConfiguredError(message.channel);
    const { data, error } = await this.client.emails.send(
      { from: this.from, to: message.to, subject: message.subject ?? '', text: message.text },
      message.idempotencyKey ? { idempotencyKey: message.idempotencyKey } : {},
    );
    // The SDK reports failures in the result instead of throwing.
    if (error) throw new Error(`Resend did not accept the email: ${error.message}`);
    return { id: data?.id ?? null };
  }
}

/**
 * Production sends through Resend and refuses to start without it. Every other environment captures
 * messages in-process, except email to addresses named in EMAIL_ALLOWLIST (doc 18, section 7).
 */
export function buildMessenger(config: Config): Messenger {
  const resend =
    config.RESEND_API_KEY && config.EMAIL_FROM
      ? new ResendMessenger(config.RESEND_API_KEY, config.EMAIL_FROM, config.RESEND_BASE_URL)
      : null;
  if (config.NODE_ENV === 'production') {
    if (!resend) throw new Error('Production needs RESEND_API_KEY and EMAIL_FROM to send email.');
    return resend;
  }
  const capture = new CaptureMessenger(config.NODE_ENV === 'development');
  if (!resend) return capture;
  const allowed = new Set(config.EMAIL_ALLOWLIST.split(',').map((a) => a.trim().toLowerCase()).filter(Boolean));
  return {
    send: (m) => (m.channel === 'EMAIL' && allowed.has(m.to.toLowerCase()) ? resend.send(m) : capture.send(m)),
  };
}
