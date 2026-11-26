import { Injectable } from '@nestjs/common';
import { loadEnv } from '../config/env';
import { SmsDeliveryError, SmsProvider } from './sms.provider';

export const AT_SANDBOX_URL = 'https://api.sandbox.africastalking.com/version1/messaging';
export const AT_LIVE_URL = 'https://api.africastalking.com/version1/messaging';
const TIMEOUT_MS = 8_000;

/** Africa's Talking requires the number in E.164 format with a leading '+', e.g. +255712345678. */
export function validatePhoneNumber(e164: string): string {
  if (!/^\+[1-9][0-9]{7,14}$/.test(e164)) {
    throw new SmsDeliveryError('invalid phone number', false);
  }
  return e164;
}

interface ATRestRecipient {
  statusCode: number;
  number: string;
  status: string;
  cost?: string;
  messageId?: string;
}

interface ATResponse {
  SMSMessageData?: {
    Message?: string;
    Recipients?: ATRestRecipient[];
  };
}

@Injectable()
export class AfricasTalkingSmsProvider extends SmsProvider {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {
    super();
  }

  async send(e164: string, message: string): Promise<void> {
    const env = loadEnv();
    if (!env.AFRICASTALKING_USERNAME || !env.AFRICASTALKING_API_KEY) {
      throw new SmsDeliveryError('SMS provider is not configured', false);
    }

    const phone = validatePhoneNumber(e164);
    const isSandbox = env.AFRICASTALKING_USERNAME.trim().toLowerCase() === 'sandbox';
    const url = isSandbox ? AT_SANDBOX_URL : AT_LIVE_URL;

    const params = new URLSearchParams();
    params.set('username', env.AFRICASTALKING_USERNAME.trim());
    params.set('to', phone);
    params.set('message', message);
    if (env.AFRICASTALKING_FROM && env.AFRICASTALKING_FROM.trim() !== '') {
      params.set('from', env.AFRICASTALKING_FROM.trim());
    }

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          apiKey: env.AFRICASTALKING_API_KEY,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: params.toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new SmsDeliveryError('SMS provider unreachable', true);
    }

    // Never log the message (contains the code) or the number.
    if (res.status === 401 || res.status === 403) {
      throw new SmsDeliveryError('SMS provider rejected credentials', false);
    }
    if (!res.ok) {
      throw new SmsDeliveryError(`SMS provider error ${res.status}`, res.status >= 500 || res.status === 429);
    }

    let data: ATResponse;
    try {
      data = (await res.json()) as ATResponse;
    } catch {
      throw new SmsDeliveryError('SMS provider returned invalid response', false);
    }

    const recipients = data?.SMSMessageData?.Recipients;
    if (!recipients || recipients.length === 0) {
      throw new SmsDeliveryError('SMS provider returned no recipients', false);
    }

    const recipient = recipients[0];
    // Africa's Talking success codes:
    // 100 = Processed, 101 = Sent, 102 = Queued
    const successCodes = [100, 101, 102];
    if (!successCodes.includes(recipient.statusCode)) {
      const retryable = recipient.statusCode >= 500;
      throw new SmsDeliveryError(`SMS delivery rejected by provider (${recipient.statusCode})`, retryable);
    }
  }
}
