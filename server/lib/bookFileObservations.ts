import { MediaStatus, MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import MediaIdentifier, {
  MediaIdentifierProvider,
} from '@server/entity/MediaIdentifier';
import { hasBookFileEvidence } from '@server/lib/bookAvailability';
import { yieldToEventLoop } from '@server/lib/eventLoop';
import { In } from 'typeorm';

// Older scans can leave a catalog identity and its file observation on different
// media rows. Join observations only through an exact, service-scoped provider
// book ID, never by title or a bare provider ID. This is a read projection: do not
// merge/delete persisted media, requests, identifiers, or user-owned relations.
const keys = (media: Media): string[] => [
  ...(media.serviceId != null && media.externalServiceId != null
    ? [`ebook:${media.serviceId}:${media.externalServiceId}`]
    : []),
  ...(media.audiobookServiceId != null &&
  media.audiobookExternalServiceId != null
    ? [
        `audiobook:${media.audiobookServiceId}:${media.audiobookExternalServiceId}`,
      ]
    : []),
];

// small enough that one batch is a short pause for everyone else
const QUERY_BATCH_SIZE = 200;
const batches = <T>(values: T[]): T[][] =>
  Array.from({ length: Math.ceil(values.length / QUERY_BATCH_SIZE) }, (_, i) =>
    values.slice(i * QUERY_BATCH_SIZE, (i + 1) * QUERY_BATCH_SIZE)
  );

export async function projectBookFileObservations(
  items: Media[]
): Promise<Map<number, Media>> {
  const found = new Map(
    items.filter((m) => m.mediaType === MediaType.BOOK).map((m) => [m.id, m])
  );
  const foreignIds = new Map<number, string[]>();
  const scopedKeys = (media: Media): string[] => [
    ...keys(media),
    ...(foreignIds.get(media.id) ?? []).flatMap((value) => [
      ...(media.serviceId != null
        ? [`foreign-ebook:${media.serviceId}:${encodeURIComponent(value)}`]
        : []),
      ...(media.audiobookServiceId != null
        ? [
            `foreign-audiobook:${media.audiobookServiceId}:${encodeURIComponent(value)}`,
          ]
        : []),
    ]),
  ];
  const queried = new Set<string>();
  for (let depth = 0; depth < 8; depth++) {
    const unknown = [...found.keys()].filter((id) => !foreignIds.has(id));
    for (const batch of batches(unknown)) {
      batch.forEach((id) => foreignIds.set(id, []));
      // only the id and the value: loading each identifier's whole media row
      // made this the slowest part of a large library read
      const identifiers = await getRepository(MediaIdentifier)
        .createQueryBuilder('identifier')
        .innerJoin('identifier.media', 'media')
        .select('media.id', 'mediaId')
        .addSelect('identifier.value', 'value')
        .where('media.id IN (:...ids)', { ids: batch })
        .andWhere('identifier.provider = :provider', {
          provider: MediaIdentifierProvider.READARR,
        })
        .getRawMany<{ mediaId: number | string; value: string | null }>();
      for (const identifier of identifiers)
        if (identifier.value)
          foreignIds.get(Number(identifier.mediaId))?.push(identifier.value);
      // the driver is synchronous: let waiting requests run between batches
      await yieldToEventLoop();
    }
    const pending = [
      ...new Set([...found.values()].flatMap(scopedKeys)),
    ].filter((key) => !queried.has(key));
    if (!pending.length) break;

    // One indexed query per service and batch, instead of an OR of a hundred
    // conditions per query (which SQLite answers by scanning, and which ran
    // synchronously for most of a minute on a library of a few thousand books).
    const links = new Map<string, number[]>();
    const foreign = new Map<string, string[]>();
    for (const key of pending) {
      queried.add(key);
      const [format, service, external] = key.split(':');
      if (format.startsWith('foreign-')) {
        const group = `${format.slice('foreign-'.length)}:${service}`;
        foreign.set(group, [
          ...(foreign.get(group) ?? []),
          decodeURIComponent(external),
        ]);
      } else {
        const group = `${format}:${service}`;
        links.set(group, [...(links.get(group) ?? []), Number(external)]);
      }
    }
    const serviceWhere = (group: string) => {
      const [format, service] = group.split(':');
      return format === 'ebook'
        ? { format, where: { serviceId: Number(service) } }
        : { format, where: { audiobookServiceId: Number(service) } };
    };
    const matches: Media[] = [];
    for (const [group, externals] of links) {
      const { format, where } = serviceWhere(group);
      for (const batch of batches(externals)) {
        matches.push(
          ...(await getRepository(Media).find({
            where: {
              mediaType: MediaType.BOOK,
              ...where,
              ...(format === 'ebook'
                ? { externalServiceId: In(batch) }
                : { audiobookExternalServiceId: In(batch) }),
            },
          }))
        );
        await yieldToEventLoop();
      }
    }
    for (const [group, values] of foreign) {
      const { where } = serviceWhere(group);
      for (const batch of batches(values)) {
        const owners = await getRepository(MediaIdentifier)
          .createQueryBuilder('identifier')
          .innerJoin('identifier.media', 'media')
          .select('media.id', 'mediaId')
          .where('identifier.provider = :provider', {
            provider: MediaIdentifierProvider.READARR,
          })
          .andWhere('identifier.value IN (:...values)', { values: batch })
          .getRawMany<{ mediaId: number | string }>();
        const ownerIds = [
          ...new Set(owners.map(({ mediaId }) => Number(mediaId))),
        ].filter((id) => !found.has(id));
        for (const ids of batches(ownerIds))
          matches.push(
            ...(await getRepository(Media).find({
              where: { id: In(ids), mediaType: MediaType.BOOK, ...where },
            }))
          );
        await yieldToEventLoop();
      }
    }
    for (const match of matches)
      if (!found.has(match.id)) found.set(match.id, match);
  }
  const byKey = new Map<string, Media[]>();
  for (const media of found.values())
    for (const key of scopedKeys(media))
      byKey.set(key, [...(byKey.get(key) ?? []), media]);
  return new Map(
    items.map((item) => {
      if (
        item.mediaType !== MediaType.BOOK ||
        [MediaStatus.BLOCKLISTED, MediaStatus.DELETED].includes(item.status)
      )
        return [item.id, item];
      const related = new Map<number, Media>([[item.id, item]]);
      const queue = [item];
      for (let i = 0; i < queue.length; i++)
        for (const key of scopedKeys(queue[i]))
          for (const candidate of byKey.get(key) ?? []) {
            if (!related.has(candidate.id)) {
              related.set(candidate.id, candidate);
              queue.push(candidate);
            }
          }
      if (related.size === 1) return [item.id, item];
      const confirmed = [...related.values()]
        .filter((m) =>
          [MediaStatus.AVAILABLE, MediaStatus.PARTIALLY_AVAILABLE].includes(
            m.status
          )
        )
        .sort((a, b) => a.id - b.id);
      const result = new Media({ ...item });
      // A pending row may retain stale player references. They cannot become
      // evidence merely because another format has confirmed files.
      result.audiobookLibraryServiceId = null;
      result.audiobookLibraryItemId = null;
      result.hasPlexAudiobookFile = false;
      result.ratingKey = null;
      result.availableEbookServiceIds = [
        ...new Set(confirmed.flatMap((m) => m.availableEbookServiceIds ?? [])),
      ];
      result.availableAudiobookServiceIds = [
        ...new Set(
          confirmed.flatMap((m) => m.availableAudiobookServiceIds ?? [])
        ),
      ];
      const abs = confirmed.find(
        (m) => m.audiobookLibraryServiceId != null && !!m.audiobookLibraryItemId
      );
      if (abs) {
        result.audiobookLibraryServiceId = abs.audiobookLibraryServiceId;
        result.audiobookLibraryItemId = abs.audiobookLibraryItemId;
      }
      const plex = confirmed.find((m) => m.hasPlexAudiobookFile || m.ratingKey);
      if (plex) {
        result.hasPlexAudiobookFile =
          plex.hasPlexAudiobookFile === true || !!plex.ratingKey;
        result.ratingKey = plex.ratingKey;
      }
      if (
        hasBookFileEvidence(result, 'ebook') ||
        hasBookFileEvidence(result, 'audiobook')
      )
        result.status = MediaStatus.AVAILABLE;
      return [item.id, result];
    })
  );
}
