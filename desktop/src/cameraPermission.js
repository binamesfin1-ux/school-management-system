// Media permission decision for the hidden camera window.
//
// Chromium asks the permission check handler before issuing the full media
// request. That preliminary check can report mediaType 'unknown', while the
// request handler that follows carries the exact mediaTypes list. Allowing
// 'unknown' (and no type at all) during the check is safe because the request
// handler still rejects microphone/audio and anything not requested by the
// camera window itself.

function mediaTypesOf(details) {
  if (!details || typeof details !== 'object') return [];
  if (Array.isArray(details.mediaTypes)) return details.mediaTypes;
  if (typeof details.mediaType === 'string' && details.mediaType) {
    return [details.mediaType];
  }
  return [];
}

function cameraMediaAllowed(details) {
  const types = mediaTypesOf(details);
  if (types.length === 0) return true;
  return types.every((type) => type === 'video' || type === 'unknown');
}

module.exports = { cameraMediaAllowed, mediaTypesOf };
