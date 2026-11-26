import { CanActivate, ExecutionContext, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify, JWTPayload, JWTVerifyGetKey } from 'jose';
import { loadEnv } from '../config/env';

export interface AuthUser { id: string; }

/** Verifies a Supabase-issued access token. Does NOT trust role claims: staff roles come from the database. */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly secret?: Uint8Array;
  private readonly jwks: JWTVerifyGetKey;
  private readonly issuer: string;
  private readonly logger = new Logger(AuthGuard.name);

  constructor() {
    const env = loadEnv();
    this.issuer = `${env.SUPABASE_URL}/auth/v1`;
    if (env.SUPABASE_JWT_SECRET) this.secret = new TextEncoder().encode(env.SUPABASE_JWT_SECRET);
    this.jwks = createRemoteJWKSet(new URL(`${this.issuer}/.well-known/jwks.json`));
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers['authorization'];
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException();
    try {
      const token = header.slice(7);
      const { alg } = decodeProtectedHeader(token);
      const opts = { issuer: this.issuer, audience: 'authenticated' };
      let payload: JWTPayload;
      if (alg === 'HS256') {
        const secret = this.secret;
        if (!secret) throw new Error('SUPABASE_JWT_SECRET is not configured for HS256');
        ({ payload } = await jwtVerify(token, secret, { ...opts, algorithms: ['HS256'] }));
      } else if (alg === 'ES256' || alg === 'RS256') {
        ({ payload } = await jwtVerify(token, this.jwks, { ...opts, algorithms: [alg] }));
      } else {
        throw new Error(`Unsupported JWT algorithm: ${String(alg)}`);
      }

      if (!payload.sub) throw new Error('no subject');
      req.user = { id: payload.sub } satisfies AuthUser;
      return true;
    } catch (error) {
      const details = error instanceof Error
        ? {
          name: error.name,
          code: 'code' in error ? String(error.code) : undefined,
          message: error.message,
        }
        : { name: typeof error, message: String(error) };
      this.logger.warn(`JWT verification failed: ${JSON.stringify(details)}`);
      throw new UnauthorizedException();
    }
  }
}
