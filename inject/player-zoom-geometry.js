export const MIN_VIDEO_ZOOM = 1;
export const MAX_VIDEO_ZOOM = 8;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function zoomScale(value) {
  return clamp(Number.isNaN(value) ? MIN_VIDEO_ZOOM : value, MIN_VIDEO_ZOOM, MAX_VIDEO_ZOOM);
}

function center(value, stage, image, scale) {
  if (scale === MIN_VIDEO_ZOOM || !(stage > 0 && image > 0) || image * scale <= stage) return 0.5;
  const margin = stage / (2 * image * scale);
  return clamp(Number.isFinite(value) ? value : 0.5, margin, 1 - margin);
}

export function fitVideo(size, aspectRatio, objectFit = 'contain') {
  if (!(size.width > 0 && size.height > 0 && aspectRatio > 0) || !Number.isFinite(aspectRatio)) {
    return { width: 0, height: 0 };
  }

  if (objectFit === 'fill') return { width: size.width, height: size.height };
  if (objectFit === 'cover') return {
    width: Math.max(size.width, size.height * aspectRatio),
    height: Math.max(size.height, size.width / aspectRatio),
  };

  const width = Math.min(size.width, size.height * aspectRatio);
  return { width, height: width / aspectRatio };
}

export function constrainZoom(zoom, size, image) {
  const scale = zoomScale(zoom.scale);
  return {
    scale,
    x: center(zoom.x, size.width, image.width, scale),
    y: center(zoom.y, size.height, image.height, scale),
  };
}

// Pointer coordinates are relative to the stage, including any letterboxing.
export function zoomAt(zoom, nextScale, point, size, image) {
  const current = constrainZoom(zoom, size, image);
  const scale = zoomScale(nextScale);
  const difference = 1 / current.scale - 1 / scale;
  return constrainZoom(
    {
      scale,
      x: image.width > 0
        ? current.x + ((point.x - size.width / 2) / image.width) * difference
        : 0.5,
      y: image.height > 0
        ? current.y + ((point.y - size.height / 2) / image.height) * difference
        : 0.5,
    },
    size,
    image,
  );
}

export function panZoom(zoom, delta, size, image) {
  const current = constrainZoom(zoom, size, image);
  return constrainZoom(
    {
      ...current,
      x: image.width > 0 ? current.x - delta.x / (image.width * current.scale) : 0.5,
      y: image.height > 0 ? current.y - delta.y / (image.height * current.scale) : 0.5,
    },
    size,
    image,
  );
}

export function zoomTransform(zoom, image) {
  const scale = zoomScale(zoom.scale);
  if (scale === MIN_VIDEO_ZOOM) return 'translate(0px, 0px) scale(1)';
  const x = (0.5 - zoom.x) * image.width * scale;
  const y = (0.5 - zoom.y) * image.height * scale;
  return `translate(${x}px, ${y}px) scale(${scale})`;
}

export function visibleVideoRect(zoom, size, image) {
  const current = constrainZoom(zoom, size, image);
  const halfWidth = image.width > 0 ? size.width / (2 * image.width * current.scale) : 0.5;
  const halfHeight = image.height > 0 ? size.height / (2 * image.height * current.scale) : 0.5;
  const x = clamp(current.x - halfWidth, 0, 1);
  const y = clamp(current.y - halfHeight, 0, 1);
  return {
    x,
    y,
    width: clamp(current.x + halfWidth, 0, 1) - x,
    height: clamp(current.y + halfHeight, 0, 1) - y,
  };
}
