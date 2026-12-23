import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

loadDotenv({ quiet: true });

const isTest = process.env.NODE_ENV === 'test';
const isProd = process.env.NODE_ENV === 'production';

function cleanEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(source)) {
    const value = raw?.trim();
    if (value && !/<[^>]+>/.test(value)) out[key] = value;
  }
  return out;
}

const postgresUrl = z
  .string()
  .min(1)
  .refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgres:// or postgresql:// connection string');

const supabaseVar = isProd ? z.string().min(1) : z.string().optional();

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    REGION: z
      .string()
      .toLowerCase()
      .pipe(z.enum(['pk', 'us']))
      .default('pk'),
    TIME_ZONE: z
      .string()
      .refine((v) => {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: v });
          return true;
        } catch {
          return false;
        }
      }, 'must be an IANA time zone, e.g. America/New_York')
      .optional(),

    DATABASE_URL: isTest ? postgresUrl.optional() : postgresUrl,
    TEST_DATABASE_URL: isTest ? postgresUrl : postgresUrl.optional(),
    DATABASE_SSL: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    DATABASE_SSL_CA: z.string().optional(),
    DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
    DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).default(25_000),

    SUPABASE_URL: isProd ? z.url() : z.url().optional(),
    SUPABASE_SERVICE_ROLE_KEY: supabaseVar,
    SUPABASE_ANON_KEY: supabaseVar,
    R2_ACCOUNT_ID: z
      .string()
      .regex(/^[a-f0-9]{32}$/, 'must be the 32 character Cloudflare account ID')
      .optional(),
    R2_ACCESS_KEY_ID: z.string().optional(),
    R2_SECRET_ACCESS_KEY: z.string().optional(),
    R2_BUCKET: z.string().optional(),
    PUBLIC_API_URL: z
      .url()
      .transform((v) => v.replace(/\/+$/, ''))
      .optional(),
    PATIENT_LINK_SECRET: isProd ? z.string().min(32) : z.string().min(32).optional(),

    JWT_SECRET: isProd ? z.string().min(32) : z.string().min(32).optional(),
    AUTH_COOKIE_SAMESITE: z
      .string()
      .toLowerCase()
      .pipe(z.enum(['lax', 'strict', 'none']))
      .default('lax'),
    AUTH_COOKIE_DOMAIN: z.string().trim().min(1).optional(),

    UPSTASH_REDIS_REST_URL: z.url().optional(),
    UPSTASH_REDIS_REST_TOKEN: z.string().optional(),
    KV_REST_API_URL: z.url().optional(),
    KV_REST_API_TOKEN: z.string().optional(),

    WHATSAPP_PHONE_NUMBER_ID: z
      .string()
      .regex(/^\d+$/, 'must be the Phone number ID, digits only')
      .optional(),
    WHATSAPP_ACCESS_TOKEN: z.string().optional(),
    WHATSAPP_OTP_TEMPLATE: z.string().default('login_otp'),
    WHATSAPP_OTP_LANGUAGE: z.string().default('en'),
    WHATSAPP_API_VERSION: z
      .string()
      .regex(/^v\d+\.\d+$/, 'must look like v24.0')
      .default('v24.0'),

    GOOGLE_MEET_CLIENT_ID: z.string().trim().min(1).optional(),
    GOOGLE_MEET_CLIENT_SECRET: z.string().trim().min(1).optional(),
    GOOGLE_MEET_REFRESH_TOKEN: z.string().trim().min(1).optional(),

    WEB_PUSH_PUBLIC_KEY: z.string().optional(),
    WEB_PUSH_PRIVATE_KEY: z.string().optional(),
    WEB_PUSH_SUBJECT: z.string().optional(),

    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean),
      ),

    AI_PROVIDER: z.enum(['openai', 'gemini']).optional(),
    OPENAI_API_KEY: z.string().optional(),
    OPENAI_MODEL: z.string().default('gpt-5.4-mini'),
    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().default('gemini-3.5-flash'),
    GEMINI_FALLBACK_MODEL: z.string().default('gemini-3.5-flash'),

    SUPER_ADMIN_EMAIL: z.union([z.email(), z.literal('')]).optional(),
    SUPER_ADMIN_PASSWORD: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'test' && env.DATABASE_URL && env.TEST_DATABASE_URL === env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['TEST_DATABASE_URL'],
        message: 'TEST_DATABASE_URL must NOT equal DATABASE_URL (tests truncate tables)',
      });
    }
    if (env.JWT_SECRET && env.JWT_SECRET === env.PATIENT_LINK_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['PATIENT_LINK_SECRET'],
        message: 'PATIENT_LINK_SECRET must be different from JWT_SECRET',
      });
    }
  });

const parsed = envSchema.safeParse(cleanEnv(process.env));

if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  process.stderr.write(`Invalid environment configuration:\n${issues}\n`);
  process.exit(1);
}

export const env = parsed.data;

export const databaseUrl: string = (env.NODE_ENV === 'test' ? env.TEST_DATABASE_URL : env.DATABASE_URL) ?? '';

export const isProduction = env.NODE_ENV === 'production';
