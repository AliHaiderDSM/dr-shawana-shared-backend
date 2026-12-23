import { env } from '../config/env';
import { AppError } from './errors';
import { logger } from './logger';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const MEET_API = 'https://meet.googleapis.com/v2';
const TIMEOUT_MS = 10_000;
const MEET_LINK_PREFIX = 'https://meet.google.com/';

export interface MeetSpace {
  name: string;
  meetingUri: string;
}

interface TokenAnswer {
  access_token?: string;
  expires_in?: number;
  error?: string;
}

interface GoogleError {
  error?: { code?: number; status?: string };
}

export const googleMeetEnabled = () =>
  Boolean(env.GOOGLE_MEET_CLIENT_ID && env.GOOGLE_MEET_CLIENT_SECRET && env.GOOGLE_MEET_REFRESH_TOKEN);

const unreachable = () =>
  AppError.badGateway('Google Meet is not reachable right now. Try again in a minute.');

let cachedToken: { value: string; expiresAt: number } | null = null;

async function accessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_MEET_CLIENT_ID ?? '',
      client_secret: env.GOOGLE_MEET_CLIENT_SECRET ?? '',
      refresh_token: env.GOOGLE_MEET_REFRESH_TOKEN ?? '',
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  const answer = response ? ((await response.json().catch(() => null)) as TokenAnswer | null) : null;
  if (!response?.ok || !answer?.access_token) {
    logger.error(
      { status: response?.status, googleError: answer?.error },
      'Google did not give a Meet access token',
    );
    if (answer?.error === 'invalid_grant')
      throw AppError.badGateway(
        'The clinic Google account must be connected again before meetings can be created. Ask the clinic admin.',
      );
    throw unreachable();
  }
  cachedToken = { value: answer.access_token, expiresAt: Date.now() + (answer.expires_in ?? 3600) * 1000 };
  return cachedToken.value;
}

async function post(path: string, body: object, retried = false): Promise<unknown> {
  const response = await fetch(`${MEET_API}/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  if (!response) throw unreachable();
  if (response.status === 401 && !retried) {
    cachedToken = null;
    return post(path, body, true);
  }
  const answer = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const problem = (answer as GoogleError | null)?.error;
    logger.error(
      {
        status: response.status,
        googleCode: problem?.code,
        googleStatus: problem?.status,
        path: path.split('/')[0],
      },
      'Google Meet refused the request',
    );
    throw unreachable();
  }
  return answer;
}

export const googleMeet = {
  async createSpace(): Promise<MeetSpace> {
    if (!googleMeetEnabled())
      throw AppError.unprocessable('Video meetings are not set up yet. Ask the clinic admin.');
    const space = (await post('spaces', { config: { accessType: 'OPEN', entryPointAccess: 'ALL' } })) as {
      name?: string;
      meetingUri?: string;
    } | null;
    if (!space?.name || !space.meetingUri?.startsWith(MEET_LINK_PREFIX)) throw unreachable();
    return { name: space.name, meetingUri: space.meetingUri };
  },

  async endConference(spaceName: string): Promise<void> {
    if (!googleMeetEnabled()) return;
    await post(`${spaceName}:endActiveConference`, {}).catch(() => undefined);
  },
};
