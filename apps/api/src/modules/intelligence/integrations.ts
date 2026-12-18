import { Controller, Get, Inject, Injectable, Optional } from '@nestjs/common';
import type { IntegrationView } from '@erp/contracts';
import type { Config } from '../../common/config.js';
import { CONFIG } from '../../common/tokens.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { list } from '../operations/shared.js';
import { AI_PROVIDER, type AiProvider } from './ai.js';

/**
 * Which outside services are connected. This says whether, never what: no key, secret or address is ever returned,
 * and "connected" means set up here, not that the provider has been tried.
 */
@Injectable()
export class Integrations {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Optional() @Inject(AI_PROVIDER) private readonly ai: AiProvider | null,
  ) {}

  all(): IntegrationView[] {
    const c = this.config;
    const row = (key: IntegrationView['key'], name: string, what: string, missing: string[], howTo: string): IntegrationView => ({
      key, name, what, state: missing.length === 0 ? 'CONNECTED' : 'NOT_CONNECTED', howTo: missing.length === 0 ? '' : `${howTo} Missing: ${missing.join(', ')}.`,
    });
    const need = (pairs: [string, unknown][]) => pairs.filter(([, v]) => !v).map(([k]) => k);
    return [
      row('EMAIL', 'Email (Resend)', 'Sends invitations, password resets, receipts and notices by email.', need([['RESEND_API_KEY', c.RESEND_API_KEY], ['EMAIL_FROM', c.EMAIL_FROM]]), 'Ask your technical contact to add the Resend settings to the server.'),
      row('TEXT_MESSAGES', 'Text messages', 'Sends sign-in codes and urgent alerts by text message.', ['a text-message provider'], 'No text-message provider has been connected yet, so these messages are not sent from this system.'),
      row('ONLINE_PAYMENTS', 'Online payments (Razorpay)', 'Lets parents pay fees online and records the payments that come back.', need([['RAZORPAY_KEY_ID', c.RAZORPAY_KEY_ID], ['RAZORPAY_KEY_SECRET', c.RAZORPAY_KEY_SECRET], ['RAZORPAY_WEBHOOK_SECRET', c.RAZORPAY_WEBHOOK_SECRET]]), 'Ask your technical contact to add the Razorpay settings to the server.'),
      row('FILE_STORAGE', 'File storage', 'Keeps uploaded documents, photos and certificates.', need([['S3_ENDPOINT', c.S3_ENDPOINT], ['S3_ACCESS_KEY', c.S3_ACCESS_KEY], ['S3_SECRET_KEY', c.S3_SECRET_KEY]]), 'Ask your technical contact to add the storage settings to the server.'),
      row('VIRUS_CHECK', 'Virus check', 'Checks every uploaded file before anyone can open it.', need([['CLAMAV_HOST', c.CLAMAV_HOST]]), 'Ask your technical contact to connect the virus scanner.'),
      row('AI_SUMMARIES', 'AI summaries', 'Writes short summaries for the Principal. Only totals are sent, never names.', this.ai?.configured ? [] : ['an AI provider the school has chosen'], 'The school has not chosen an AI provider, so nothing is sent anywhere.'),
    ];
  }
}

@Controller()
export class IntegrationsController {
  constructor(private readonly integrations: Integrations) {}

  @RequirePermission('integrations.read')
  @Get('integrations/status')
  all() {
    return list(this.integrations.all());
  }
}
