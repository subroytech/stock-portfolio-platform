import 'dotenv/config';
import ms from 'ms';

function num(value: string | undefined, fallback: number): number {
  const n = parseInt(value ?? '', 10);
  return Number.isNaN(n) ? fallback : n;
}

export interface Env {
  port: number;
  databaseUrl: string;

  fmpApiKey: string;
  fmpBaseUrl: string;
  fmp3BaseUrl: string;
  fmp4BaseUrl: string;

  finnhubApiKey: string;
  finnhubBaseUrl: string;

  analysisServiceUrl: string;

  rateLimitWindowMs: number;
  rateLimitMaxPerUser: number;
  rateLimitMaxPerIp: number;

  jwtSecret: string;
  jwtExpiresIn: string;
  jwtExpiresInMs: number;
  // "Login-as" impersonation sessions deliberately expire far sooner than a normal login - a
  // tighter blast radius for an elevated-but-borrowed session. Its own httpOnly cookie's maxAge
  // is set to this, same "derived, can't drift" reasoning as jwtExpiresInMs above.
  impersonationExpiresIn: string;
  impersonationExpiresInMs: number;
  // Self-Registration & Password Policy - Forgot Password's challenge/reset tokens (auth
  // .service.ts's signPasswordResetChallengeToken/signPasswordResetToken) are short-lived,
  // stateless, single-purpose JWTs, same pattern as impersonationExpiresIn above.
  passwordResetExpiresIn: string;
  frontendOrigin: string;
  nodeEnv: string;
  // Number of reverse-proxy hops in front of this app (Railway's edge = 1). 0 = no proxy
  // (local dev). Express needs this to read the real client IP from X-Forwarded-For; without
  // it every user behind a proxy shares the proxy's IP and the per-IP rate limiter
  // (middleware/rateLimit.ts) throttles them all together.
  trustProxyHops: number;

  apiKeyEncryptionKey: string;
}

// DATABASE_URL is intentionally allowed to be blank here — it's a CockroachDB
// Cloud connection string set per-environment in .env (never committed).
// pool.ts is what actually requires it, not boot.
const env: Readonly<Env> = {
  port: num(process.env.PORT, 4000),
  databaseUrl: process.env.DATABASE_URL || '',

  fmpApiKey: process.env.FMP_API_KEY || '',
  fmpBaseUrl: process.env.FMP_BASE_URL || 'https://financialmodelingprep.com/stable',
  fmp3BaseUrl: process.env.FMP3_BASE_URL || 'https://financialmodelingprep.com/v3',
  fmp4BaseUrl: process.env.FMP4_BASE_URL || 'https://financialmodelingprep.com/v4',

  finnhubApiKey: process.env.FINNHUB_API_KEY || '',
  finnhubBaseUrl: process.env.FINNHUB_BASE_URL || 'https://finnhub.io/api/v1',

  analysisServiceUrl: process.env.ANALYSIS_SERVICE_URL || 'http://localhost:8000',

  rateLimitWindowMs: num(process.env.RATE_LIMIT_WINDOW_MS, 60000),
  rateLimitMaxPerUser: num(process.env.RATE_LIMIT_MAX_PER_USER, 30),
  rateLimitMaxPerIp: num(process.env.RATE_LIMIT_MAX_PER_IP, 60),

  jwtSecret: process.env.JWT_SECRET || '',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  // Derived from jwtExpiresIn (not a separate env var) so the JWT lifetime and
  // the cookie's maxAge can't drift out of sync with each other.
  jwtExpiresInMs: ms((process.env.JWT_EXPIRES_IN || '7d') as ms.StringValue),
  impersonationExpiresIn: process.env.IMPERSONATION_EXPIRES_IN || '1h',
  impersonationExpiresInMs: ms((process.env.IMPERSONATION_EXPIRES_IN || '1h') as ms.StringValue),
  passwordResetExpiresIn: process.env.PASSWORD_RESET_EXPIRES_IN || '10m',
  frontendOrigin: process.env.FRONTEND_ORIGIN || 'http://localhost:3000',
  nodeEnv: process.env.NODE_ENV || 'development',
  trustProxyHops: num(process.env.TRUST_PROXY_HOPS, 0),

  apiKeyEncryptionKey: process.env.API_KEY_ENCRYPTION_KEY || '',
};

export default env;
