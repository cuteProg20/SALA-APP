/** Port for sending SMS. Default network implementation is AfricasTalkingSmsProvider. */
export abstract class SmsProvider {
  /** @param e164 recipient in E.164 form, e.g. +255712345678 */
  abstract send(e164: string, message: string): Promise<void>;
}

export class SmsDeliveryError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); }
}
