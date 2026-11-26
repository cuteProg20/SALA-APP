import { AT_LIVE_URL, AT_SANDBOX_URL, AfricasTalkingSmsProvider, validatePhoneNumber } from './africastalking.provider';
import { SmsDeliveryError } from './sms.provider';

const setEnv = (extra: Record<string, string | undefined> = {}) => {
  Object.assign(
    process.env,
    {
      SUPABASE_URL: 'https://x.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'k',
      AFRICASTALKING_USERNAME: 'sandbox',
      AFRICASTALKING_API_KEY: 'test-api-key-12345',
      AFRICASTALKING_FROM: 'SALA',
    },
    extra,
  );
  for (const [k, v] of Object.entries(extra)) if (v === undefined) delete process.env[k];
};

const fakeResponse = (status: number, data?: unknown) =>
  jest.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data ?? {
      SMSMessageData: {
        Message: 'Sent to 1/1 Total Cost: KES 0.8000',
        Recipients: [{ statusCode: 101, number: '+255712345678', status: 'Success' }],
      },
    },
  }) as Response);

describe('AfricasTalkingSmsProvider', () => {
  beforeEach(() => setEnv());

  it('validates E.164 phone numbers with leading +', () => {
    expect(validatePhoneNumber('+255712345678')).toBe('+255712345678');
    expect(validatePhoneNumber('+254712345678')).toBe('+254712345678');
    expect(() => validatePhoneNumber('0712345678')).toThrow(SmsDeliveryError);
    expect(() => validatePhoneNumber('255712345678')).toThrow(SmsDeliveryError);
    expect(() => validatePhoneNumber('+123')).toThrow(SmsDeliveryError);
  });

  it('routes to sandbox URL when username is sandbox', async () => {
    const f = fakeResponse(201);
    await new AfricasTalkingSmsProvider(f as never).send('+255712345678', 'hello sandbox');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(AT_SANDBOX_URL);
    expect((init.headers as Record<string, string>).apiKey).toBe('test-api-key-12345');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect((init.headers as Record<string, string>).Accept).toBe('application/json');

    const params = new URLSearchParams(init.body as string);
    expect(params.get('username')).toBe('sandbox');
    expect(params.get('to')).toBe('+255712345678');
    expect(params.get('message')).toBe('hello sandbox');
    expect(params.get('from')).toBe('SALA');
  });

  it('routes to live URL when username is not sandbox', async () => {
    setEnv({ AFRICASTALKING_USERNAME: 'sala_production_app' });
    const f = fakeResponse(201);
    await new AfricasTalkingSmsProvider(f as never).send('+255712345678', 'hello live');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(AT_LIVE_URL);
    const params = new URLSearchParams(init.body as string);
    expect(params.get('username')).toBe('sala_production_app');
  });

  it('omits from parameter if AFRICASTALKING_FROM is unset', async () => {
    setEnv({ AFRICASTALKING_FROM: undefined });
    const f = fakeResponse(201);
    await new AfricasTalkingSmsProvider(f as never).send('+255712345678', 'hello');
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    const params = new URLSearchParams(init.body as string);
    expect(params.has('from')).toBe(false);
  });

  it('fails clearly (non-retryable) when credentials are not configured', async () => {
    setEnv({ AFRICASTALKING_API_KEY: undefined });
    await expect(new AfricasTalkingSmsProvider(fakeResponse(200) as never).send('+255712345678', 'x')).rejects.toMatchObject({
      retryable: false,
    });
  });

  it.each([
    [401, false],
    [403, false],
    [400, false],
    [429, true],
    [500, true],
    [503, true],
  ])('status %i -> retryable=%s', async (status, retryable) => {
    await expect(new AfricasTalkingSmsProvider(fakeResponse(status) as never).send('+255712345678', 'x')).rejects.toMatchObject({
      retryable,
    });
  });

  it('treats recipient status codes 100, 101, 102 as success', async () => {
    for (const code of [100, 101, 102]) {
      const f = fakeResponse(201, {
        SMSMessageData: {
          Message: 'Success',
          Recipients: [{ statusCode: code, number: '+255712345678', status: 'Success' }],
        },
      });
      await expect(new AfricasTalkingSmsProvider(f as never).send('+255712345678', 'x')).resolves.toBeUndefined();
    }
  });

  it('rejects with retryable=false when recipient status code indicates permanent error (e.g. 403, 405)', async () => {
    const f = fakeResponse(201, {
      SMSMessageData: {
        Message: 'Error',
        Recipients: [{ statusCode: 405, number: '+255712345678', status: 'InsufficientBalance' }],
      },
    });
    await expect(new AfricasTalkingSmsProvider(f as never).send('+255712345678', 'x')).rejects.toMatchObject({
      retryable: false,
    });
  });

  it('rejects with retryable=true when recipient status code indicates upstream server error (e.g. 500)', async () => {
    const f = fakeResponse(201, {
      SMSMessageData: {
        Message: 'Error',
        Recipients: [{ statusCode: 500, number: '+255712345678', status: 'InternalServerError' }],
      },
    });
    await expect(new AfricasTalkingSmsProvider(f as never).send('+255712345678', 'x')).rejects.toMatchObject({
      retryable: true,
    });
  });

  it('rejects when recipients list is empty', async () => {
    const f = fakeResponse(201, {
      SMSMessageData: {
        Message: 'Sent to 0/1',
        Recipients: [],
      },
    });
    await expect(new AfricasTalkingSmsProvider(f as never).send('+255712345678', 'x')).rejects.toMatchObject({
      retryable: false,
    });
  });

  it('treats network failure as retryable', async () => {
    const f = jest.fn(async () => {
      throw new Error('boom');
    });
    await expect(new AfricasTalkingSmsProvider(f as never).send('+255712345678', 'x')).rejects.toMatchObject({
      retryable: true,
    });
  });

  it('error messages never contain the secret, phone number, or message body', async () => {
    try {
      await new AfricasTalkingSmsProvider(fakeResponse(401) as never).send('+255712345678', 'secret OTP 424242');
      fail('should have thrown');
    } catch (e) {
      const m = (e as Error).message;
      expect(m).not.toMatch(/test-api-key-12345|255712345678|424242/);
    }
  });
});
