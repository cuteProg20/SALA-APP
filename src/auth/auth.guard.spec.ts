import { ExecutionContext } from '@nestjs/common';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { AuthGuard } from './auth.guard';

const secret = 'test-secret-test-secret-test-secret-123';
let signingKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

const createContext = (authorization: string) => {
  const req: { headers: { authorization: string }; user?: { id: string } } = {
    headers: { authorization },
  };
  const context = {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { context, req };
};

describe('AuthGuard', () => {
  let jwksServer: Server;
  let supabaseUrl: string;
  let jwksPath: string | undefined;
  let originalUrl: string | undefined;
  let originalSecret: string | undefined;
  let originalServiceRoleKey: string | undefined;

  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    signingKey = privateKey;
    const jwk = await exportJWK(publicKey);
    jwksServer = createServer((req, res) => {
      jwksPath = req.url;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: [{ ...jwk, kid: 'test-key', alg: 'ES256', use: 'sig' }] }));
    });
    await new Promise<void>((resolve) => jwksServer.listen(0, '127.0.0.1', resolve));
    const address = jwksServer.address() as AddressInfo;
    supabaseUrl = `http://127.0.0.1:${address.port}/`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => jwksServer.close((error) => error ? reject(error) : resolve()));
  });

  beforeEach(() => {
    originalUrl = process.env.SUPABASE_URL;
    originalSecret = process.env.SUPABASE_JWT_SECRET;
    originalServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  });

  afterEach(() => {
    if (originalUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalUrl;
    if (originalSecret === undefined) delete process.env.SUPABASE_JWT_SECRET;
    else process.env.SUPABASE_JWT_SECRET = originalSecret;
    if (originalServiceRoleKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceRoleKey;
  });

  it('verifies ES256 tokens using JWKS even when the legacy secret is configured', async () => {
    process.env.SUPABASE_URL = supabaseUrl;
    process.env.SUPABASE_JWT_SECRET = secret;
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
      .setSubject('asymmetric-user')
      .setIssuer(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1`)
      .setAudience('authenticated')
      .setExpirationTime('5m')
      .sign(signingKey);

    const { context, req } = createContext(`Bearer ${token}`);
    expect(await new AuthGuard().canActivate(context)).toBe(true);
    expect(req.user).toEqual({ id: 'asymmetric-user' });
    expect(jwksPath).toBe('/auth/v1/.well-known/jwks.json');
  });

  it('verifies HS256 tokens using SUPABASE_JWT_SECRET', async () => {
    process.env.SUPABASE_URL = 'https://vlbdjettoppxyljlpoda.supabase.co';
    process.env.SUPABASE_JWT_SECRET = secret;
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('symmetric-user')
      .setIssuer('https://vlbdjettoppxyljlpoda.supabase.co/auth/v1')
      .setAudience('authenticated')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(secret));

    const { context, req } = createContext(`Bearer ${token}`);
    expect(await new AuthGuard().canActivate(context)).toBe(true);
    expect(req.user).toEqual({ id: 'symmetric-user' });
  });

  it('normalizes a trailing slash in SUPABASE_URL before building the issuer and JWKS URL', async () => {
    process.env.SUPABASE_URL = supabaseUrl;
    delete process.env.SUPABASE_JWT_SECRET;
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
      .setSubject('trailing-slash-user')
      .setIssuer(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1`)
      .setAudience('authenticated')
      .setExpirationTime('5m')
      .sign(signingKey);

    const { context, req } = createContext(`Bearer ${token}`);
    expect(await new AuthGuard().canActivate(context)).toBe(true);
    expect(req.user).toEqual({ id: 'trailing-slash-user' });
    expect(jwksPath).toBe('/auth/v1/.well-known/jwks.json');
  });
});
