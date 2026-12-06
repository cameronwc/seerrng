// Which music service an album's "Request MP3" and "Request FLAC" buttons use.
import type { MusicServiceSummary } from './api';

type MusicFormat = 'mp3' | 'flac';

/** A service is MP3 or FLAC by SeerrNG's label for it, else by its name. */
export const musicServiceQuality = (
  service: Pick<MusicServiceSummary, 'name' | 'musicQuality'>
): MusicFormat | undefined =>
  service.musicQuality ??
  (/\b(?:FLAC|LOSSLESS)\b/i.test(service.name)
    ? 'flac'
    : /\bMP3\b/i.test(service.name)
      ? 'mp3'
      : undefined);

/**
 * The services one format's button can request through.
 *
 * Services labelled MP3 or FLAC (by name or quality profile) answer only their
 * own format. When no service is labelled at all (one Lidarr named "Lidarr"
 * with the profile "Any", say), neither button would work: then both use every
 * service, the standard one first chosen by the caller, and the request goes
 * out with that service's own profile. `anyQuality` says so, so the caller
 * does not match availability by format.
 */
export const musicFormatServices = <
  T extends Pick<MusicServiceSummary, 'name' | 'musicQuality'>,
>(
  services: T[],
  quality: MusicFormat
): { options: T[]; anyQuality: boolean } => {
  const labelled = services.some((service) => musicServiceQuality(service));
  if (labelled || !services.length) {
    return {
      options: services.filter(
        (service) => musicServiceQuality(service) === quality
      ),
      anyQuality: false,
    };
  }
  return { options: services, anyQuality: true };
};
