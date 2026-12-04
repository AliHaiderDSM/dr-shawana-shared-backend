import { type Actor } from '../../lib/actor';
import { repo } from '../../database/transaction';
import { AppVersionSettings } from './app-version.entity';
import { type UpdateAppVersionInput } from './app-version.schemas';

function toDto(row: AppVersionSettings) {
  return {
    latestVersion: row.latestVersion,
    minSupportedVersion: row.minSupportedVersion,
    androidUrl: row.androidUrl,
    iosUrl: row.iosUrl,
    message: row.message,
  };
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
    row.latestVersion = input.latestVersion;
    row.minSupportedVersion = input.minSupportedVersion;
    row.androidUrl = input.androidUrl;
    row.iosUrl = input.iosUrl ?? null;
    row.message = input.message ?? null;
    row.updatedBy = actor.userId;
    return toDto(await repo(AppVersionSettings).save(row));
  },
};
