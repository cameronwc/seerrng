export function normalizeJellyfinGuid(
  value: string | null | undefined
): string | null {
  if (!value) {
    return null;
  }

  const normalized = value.replace(/-/g, '').toLowerCase();

  if (!/^[0-9a-f]{32}$/.test(normalized)) {
    return null;
  }

  return normalized;
}

/**
 * A media-server item id in the form the server uses: Jellyfin's are GUIDs
 * (returned as 32 lower-case hex characters), Emby's are positive whole
 * numbers (returned as they are). Anything else is refused.
 *
 * User ids are GUIDs on both servers and stay with normalizeJellyfinGuid.
 * Item ids were checked as GUIDs too, so on Emby the library sync failed on
 * every item and no viewer's access could ever be confirmed.
 */
export function normalizeMediaServerItemId(
  value: string | null | undefined
): string | null {
  const guid = normalizeJellyfinGuid(value);
  if (guid) return guid;
  return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
    ? value
    : null;
}
