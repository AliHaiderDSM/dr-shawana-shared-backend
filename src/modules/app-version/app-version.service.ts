import { type Actor } from '../../lib/actor';
import { repo } from '../../database/transaction';
import { AppVersionSettings } from './app-version.entity';
import { AppVersionSeen } from './app-version-seen.entity';
import { type UpdateAppVersionInput } from './app-version.schemas';

interface ReportVersionInput {
  version: string;
  platform?: string | null;
}

function toDto(row: AppVersionSettings) {
  return {
    latestVersion: row.latestVersion,
    minSupportedVersion: row.minSupportedVersion,
    androidUrl: row.androidUrl,
    iosUrl: row.iosUrl,
    message: row.message,
  };
}

function compareVersions(a: string, b: string) {
  const pa = a.split('.').map((n) => Number(n));
  const pb = b.split('.').map((n) => Number(n));
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function current() {
  return repo(AppVersionSettings).createQueryBuilder('v').orderBy('v.createdAt', 'ASC').getOne();
}

export const appVersionService = {
  async get() {
    const row = await current();
    return row ? toDto(row) : null;
  },

  async update(actor: Actor, input: UpdateAppVersionInput) {
    const row = (await current()) ?? repo(AppVersionSettings).create({ createdBy: actor.userId });
    row.latestVersion = input.latestVersion ?? row.latestVersion ?? input.minSupportedVersion;
    row.minSupportedVersion = input.minSupportedVersion;
    row.androidUrl = input.androidUrl;
    row.iosUrl = input.iosUrl ?? null;
    row.message = input.message ?? null;
    row.updatedBy = actor.userId;
    return toDto(await repo(AppVersionSettings).save(row));
  },

  async report(input: ReportVersionInput) {
    await repo(AppVersionSeen).query(
      `INSERT INTO app_version_seen (version, platform, hits, last_seen_at)
       VALUES ($1, $2, 1, now())
       ON CONFLICT (version, platform)
       DO UPDATE SET hits = app_version_seen.hits + 1, last_seen_at = now(), updated_at = now()`,
      [input.version, input.platform ?? 'unknown'],
    );
  },

  async knownVersions() {
    const rows = await repo(AppVersionSeen)
      .createQueryBuilder('v')
      .select('v.version', 'version')
      .addSelect('SUM(v.hits)', 'hits')
      .addSelect('MAX(v.lastSeenAt)', 'lastSeenAt')
      .groupBy('v.version')
      .getRawMany<{ version: string; hits: string; lastSeenAt: Date }>();

    return rows
      .map((r) => ({
        version: r.version,
        hits: Number(r.hits),
        lastSeenAt: new Date(r.lastSeenAt).toISOString(),
      }))
      .sort((a, b) => compareVersions(b.version, a.version));
  },
};
