export const ENTRY_NAME_SQL = `COALESCE(NULLIF(trim((SELECT sp.first_name || ' ' || sp.last_name FROM staff_profiles sp WHERE sp.id = a.created_by)), ''), a.entered_by_name)`;
const SAME_PERSON: Record<string, string> = {
  'amna rafiq': 'amna rafique',
  ayesha: 'ayesha malik',
};
const RAW_ENTRY_KEY_SQL = `trim(regexp_replace(lower(${ENTRY_NAME_SQL}), '[^a-z0-9]+', ' ', 'g'))`;
export const ENTRY_KEY_SQL = `CASE ${RAW_ENTRY_KEY_SQL} ${Object.entries(SAME_PERSON)
  .map(([alias, key]) => `WHEN '${alias}' THEN '${key}'`)
  .join(' ')} ELSE ${RAW_ENTRY_KEY_SQL} END`;
export const rawEntryKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
export const entryKey = (name: string) => SAME_PERSON[rawEntryKey(name)] ?? rawEntryKey(name);
