// Geometry helpers for the phone evidence snapshot.
//
// The detector may run on the full camera frame or on a zoomed crop. Either
// way the evidence photo should be framed around the detected phone so it is
// clearly useful to an invigilator, while keeping some surrounding scene so the
// image is not a context-free close-up of a rectangle.

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value, min, max) {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

function validBBox(bbox) {
  return Array.isArray(bbox)
    && bbox.length >= 4
    && finite(Number(bbox[0]))
    && finite(Number(bbox[1]))
    && finite(Number(bbox[2]))
    && finite(Number(bbox[3]))
    && Number(bbox[2]) > 0
    && Number(bbox[3]) > 0;
}

// Translate a bbox reported on a zoomed sample canvas back to full-frame
// coordinates. `crop` is the source rectangle drawn into the sample canvas.
function mapCropBBox(bbox, crop, sampleWidth, sampleHeight) {
  if (!validBBox(bbox) || !crop) return [];
  const sampleW = Math.max(1, Number(sampleWidth) || 1);
  const sampleH = Math.max(1, Number(sampleHeight) || 1);
  const scaleX = Math.max(0, Number(crop.width) || 0) / sampleW;
  const scaleY = Math.max(0, Number(crop.height) || 0) / sampleH;
  const offsetX = Number(crop.x) || 0;
  const offsetY = Number(crop.y) || 0;
  return [
    offsetX + Number(bbox[0]) * scaleX,
    offsetY + Number(bbox[1]) * scaleY,
    Number(bbox[2]) * scaleX,
    Number(bbox[3]) * scaleY
  ];
}

// Source rectangle to draw for the evidence photo. Without a usable bbox the
// whole frame is used. With one, pad the box and enforce the output aspect so
// a small phone fills the snapshot instead of being a few pixels in a corner.
function computeEvidenceCrop(bbox, videoWidth, videoHeight, aspect = 4 / 3) {
  const vw = Math.max(1, Number(videoWidth) || 1);
  const vh = Math.max(1, Number(videoHeight) || 1);
  const ratio = Math.max(0.1, Number(aspect) || 4 / 3);
  if (!validBBox(bbox)) return { x: 0, y: 0, width: vw, height: vh };

  const [bx, by, bw, bh] = bbox.map(Number);
  const cx = clamp(bx + bw / 2, 0, vw);
  const cy = clamp(by + bh / 2, 0, vh);

  // Keep generous context around the phone, and never zoom closer than 40% of
  // the frame in either direction.
  let width = Math.max(bw * 1.8, vw * 0.4);
  let height = Math.max(bh * 1.8, vh * 0.4);
  if (width / height > ratio) height = width / ratio;
  else width = height * ratio;

  if (width > vw) {
    width = vw;
    height = Math.min(vh, width / ratio);
  }
  if (height > vh) {
    height = vh;
    width = Math.min(vw, height * ratio);
  }

  const x = clamp(cx - width / 2, 0, vw - width);
  const y = clamp(cy - height / 2, 0, vh - height);
  return { x, y, width, height };
}

module.exports = {
  validBBox,
  mapCropBBox,
  computeEvidenceCrop
};
