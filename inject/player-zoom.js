import { usesNativePicture, watchNativePicture, watchPlayerView } from './player-view.js';
import { constrainZoom, fitVideo, panZoom, visibleVideoRect, zoomAt, zoomTransform } from './player-zoom-geometry.js';

const INSTALL_KEY = '__tmJellyfinVideoZoom';
const DEFAULT_VIEW = { scale: 1, x: 0.5, y: 0.5 };
const DIALOG = '.dialogContainer .dialog.opened, dialog[open]';
// Jellyfin's ASS and bitmap renderers calculate their overlays from the video element's bounds.
const POSITIONED_SUBTITLES = ':is(.libassjs-canvas-parent, canvas[style*="z-index: 10"])';
const ARROWS = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

const CSS = `
  .tm-video-zoom-button[aria-pressed='true'] { color: var(--theme-primary-color, #81d7ff); }
  .tm-video-zoom-button .zoom_in::before { content: '\\e8ff'; }
  .tm-video-zoomed { overflow: hidden; }
  .tm-video-zoomed:not(:has(> ${POSITIONED_SUBTITLES})) > :is(.htmlvideoplayer, .tm-fps-canvas) {
    transform: var(--tm-video-zoom-transform, none);
    transform-origin: center;
  }
  .tm-video-zoomed > .videoSubtitles { z-index: 1; }

  #videoOsdPage.tm-video-zoom-enabled { cursor: zoom-in; }
  #videoOsdPage.tm-video-zoom-pannable { cursor: grab; }
  #videoOsdPage.tm-video-zoom-dragging { cursor: grabbing; user-select: none; }
  #videoOsdPage.tm-video-zoom-enabled > .videoOsdBottom { cursor: auto; }

  .tm-video-minimap {
    position: absolute;
    left: calc(env(safe-area-inset-left, 0px) + 0.75rem);
    z-index: 1;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.2rem;
    pointer-events: none;
  }
  .tm-video-minimap[hidden], .tm-video-minimap-image[hidden] { display: none; }
  .tm-video-minimap-image {
    position: relative;
    overflow: hidden;
    background: #03070e;
    border: 1px solid #ffffff59;
    border-radius: 0.25rem;
    box-shadow: 0 0.2rem 0.7rem #0008;
    opacity: 0.7;
  }
  .tm-video-minimap-image canvas { display: block; width: 100%; height: 100%; }
  .tm-video-minimap-crop {
    position: absolute;
    box-sizing: border-box;
    border: 1.5px solid var(--theme-primary-color, #81d7ff);
    box-shadow: 0 0 0 20rem #0007;
  }
  .tm-video-zoom-reset {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.2rem 0.35rem;
    border: 1px solid #ffffff35;
    border-radius: 0.25rem;
    color: #e5eef8;
    background: #03070ebd;
    font: 0.75rem/1.15 system-ui, sans-serif;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
    pointer-events: auto;
  }
  .tm-video-zoom-reset .material-icons { font-size: 0.95rem; }
  .tm-video-zoom-reset .replay::before { content: '\\e042'; }
  .tm-video-zoom-reset:hover { background: #172536; }
`;

function mount(video, osd, settings) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const stage = video.parentElement;
  const controls = settings.closest('.videoOsdBottom-maincontrols');
  const originalTabIndex = osd.getAttribute('tabindex');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'tm-video-zoom-button autoSize paper-icon-button-light';
  button.setAttribute('aria-label', 'Video zoom');
  button.innerHTML = '<span class="largePaperIconButton material-icons zoom_in" aria-hidden="true"></span>';
  settings.before(button);

  const minimap = document.createElement('div');
  minimap.className = 'tm-video-minimap';
  minimap.hidden = true;
  minimap.setAttribute('role', 'group');
  minimap.setAttribute('aria-label', 'Video zoom overview');
  minimap.innerHTML = `
    <div class="tm-video-minimap-image">
      <canvas aria-hidden="true"></canvas>
      <div class="tm-video-minimap-crop" role="img" aria-label="Visible video area"></div>
    </div>
    <button class="tm-video-zoom-reset" type="button" aria-label="Reset video zoom" title="Reset video zoom to 1×">
      <span class="material-icons replay" aria-hidden="true"></span><span></span>
    </button>`;
  osd.append(minimap);
  const previewImage = minimap.querySelector('.tm-video-minimap-image');
  const preview = minimap.querySelector('canvas');
  const crop = minimap.querySelector('.tm-video-minimap-crop');
  const reset = minimap.querySelector('button');
  const scaleLabel = reset.lastElementChild.appendChild(document.createTextNode(''));

  let size = { width: 0, height: 0 };
  let image = size;
  let view = DEFAULT_VIEW;
  let enabled = false;
  let available = false;
  let gesture;
  let suppressClick = false;
  let lastDrag = -Infinity;
  let frame = 0;
  let lastFrame = -Infinity;
  let context;
  const frameCallbacks = video.requestVideoFrameCallback && video.cancelVideoFrameCallback;

  function stopPreview() {
    if (frame) video.cancelVideoFrameCallback(frame);
    frame = 0;
    lastFrame = -Infinity;
  }

  function drawPreview(now = performance.now()) {
    if (!context || document.hidden || minimap.hidden || previewImage.hidden
      || video.readyState < 2 || now - lastFrame < 1000 / 15) return;
    lastFrame = now;
    try {
      context.drawImage(video, 0, 0, preview.width, preview.height);
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      // Keep the crop outline and reset control available if a frame cannot be read.
    }
  }

  function nextPreviewFrame(now) {
    frame = 0;
    drawPreview(now);
    startPreview();
  }

  function startPreview() {
    if (minimap.hidden || previewImage.hidden) return;
    context ??= preview.getContext('2d');
    if (context && !frame && frameCallbacks) frame = video.requestVideoFrameCallback(nextPreviewFrame);
  }

  function render() {
    const active = enabled && available;
    const zoomed = active && view.scale > 1;
    osd.classList.toggle('tm-video-zoom-enabled', active);
    osd.classList.toggle('tm-video-zoom-pannable', zoomed);
    stage.classList.toggle('tm-video-zoomed', zoomed);
    if (zoomed) stage.style.setProperty('--tm-video-zoom-transform', zoomTransform(view, image));
    else stage.style.removeProperty('--tm-video-zoom-transform');
    if (minimap.hidden === zoomed) minimap.hidden = !zoomed;
    if (!zoomed || previewImage.hidden) stopPreview();
    if (!zoomed) return;

    const visible = visibleVideoRect(view, size, image);
    Object.assign(crop.style, {
      left: `${visible.x * 100}%`, top: `${visible.y * 100}%`,
      width: `${visible.width * 100}%`, height: `${visible.height * 100}%`,
    });
    const label = `${view.scale.toFixed(1)}×`;
    if (scaleLabel.data !== label) scaleLabel.data = label;
    startPreview();
    drawPreview();
  }

  function stopGesture() {
    const current = gesture;
    gesture = undefined;
    if (!current?.dragging) return;
    suppressClick = true;
    lastDrag = performance.now();
    osd.classList.remove('tm-video-zoom-dragging');
    if (osd.hasPointerCapture(current.down.pointerId)) osd.releasePointerCapture(current.down.pointerId);
  }

  function syncControls() {
    button.disabled = !available;
    button.setAttribute('aria-pressed', String(enabled));
    button.title = !available ? 'Video zoom is unavailable in this playback mode'
      : enabled ? 'Disable video zoom · Return to 1×' : 'Enable video zoom · Scroll to zoom, drag to pan';
    if (enabled && available) osd.tabIndex = 0;
    else if (originalTabIndex === null) osd.removeAttribute('tabindex');
    else osd.setAttribute('tabindex', originalTabIndex);
  }

  function measure() {
    size = { width: stage.clientWidth, height: stage.clientHeight };
    const aspectRatio = video.videoWidth / video.videoHeight;
    image = fitVideo(size, aspectRatio, getComputedStyle(video).objectFit);
    available = Boolean(image.width && !video.error && !usesNativePicture(video, minimap)
      && !stage.querySelector(`:scope > ${POSITIONED_SUBTITLES}`));
    if (!available) stopGesture();
    view = constrainZoom(view, size, image);
    const bottom = controls.clientHeight;
    minimap.style.bottom = `${Math.min(bottom + 10, Math.max(10, size.height - 30))}px`;
    const width = Math.min(144, size.width / 4, (size.height - bottom - 48) * aspectRatio);
    previewImage.hidden = !(width >= 32);
    if (!previewImage.hidden) {
      previewImage.style.width = `${width}px`;
      previewImage.style.aspectRatio = String(aspectRatio);
      const pixelsWide = Math.max(1, Math.round(288 * Math.min(1, aspectRatio)));
      const pixelsHigh = Math.max(1, Math.round(288 / Math.max(1, aspectRatio)));
      if (preview.width !== pixelsWide) preview.width = pixelsWide;
      if (preview.height !== pixelsHigh) preview.height = pixelsHigh;
    }
    syncControls();
    render();
  }

  function resetView() {
    stopGesture();
    view = DEFAULT_VIEW;
    render();
  }

  function toggle() {
    if (!available) return;
    enabled = !enabled;
    syncControls();
    if (enabled) osd.focus({ preventScroll: true });
    resetView();
  }

  function pointOnStage(event) {
    if (!enabled || !available || (event.target !== osd && event.target !== video) || document.querySelector(DIALOG)) return null;
    const bounds = stage.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    if (x < 0 || x > size.width || y < 0 || y > size.height) return null;
    return { x, y };
  }

  function wheel(event) {
    if (!event.deltaY || event.ctrlKey || event.metaKey || event.altKey) return;
    const point = pointOnStage(event);
    if (!point) return;
    // Jellyfin's document-level wheel handler changes volume.
    event.preventDefault();
    event.stopPropagation();
    stopGesture();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.height : 1;
    const delta = Math.max(-500, Math.min(500, event.deltaY * unit));
    view = zoomAt(view, view.scale * Math.exp(-delta * 0.0015), point, size, image);
    render();
  }

  function pointerDown(event) {
    if (!event.isTrusted || !event.isPrimary || event.button !== 0 || event.pointerType === 'touch') return;
    if (!pointOnStage(event)) return;
    suppressClick = false;
    osd.focus({ preventScroll: true });
    if (view.scale <= 1) return;
    // Jellyfin schedules playback on the background press. Wait until we know whether it is a drag.
    if (event.target === osd) event.stopPropagation();
    gesture = { down: event, view, dragging: false };
  }

  function pointerMove(event) {
    if (gesture?.down.pointerId !== event.pointerId) return;
    const delta = { x: event.clientX - gesture.down.clientX, y: event.clientY - gesture.down.clientY };
    if (!gesture.dragging) {
      if (Math.hypot(delta.x, delta.y) < 4) return;
      osd.setPointerCapture(event.pointerId);
      gesture.dragging = true;
      osd.classList.add('tm-video-zoom-dragging');
    }
    view = panZoom(gesture.view, delta, size, image);
    render();
  }

  function pointerEnd(event) {
    if (gesture?.down.pointerId !== event.pointerId) return;
    const { down, dragging } = gesture;
    stopGesture();
    if (!dragging && event.type === 'pointerup' && down.target === osd && event.target === osd) {
      // Relay the stationary press and clear Jellyfin's window-level pointer-down state.
      osd.dispatchEvent(new PointerEvent('pointerdown', down));
      osd.dispatchEvent(new PointerEvent('pointerup', event));
    }
  }

  function suppressDragClick(event) {
    if (event.target !== osd && event.target !== video) return;
    if (performance.now() - lastDrag > 300 || (event.type === 'click' && !suppressClick)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === 'click') suppressClick = false;
  }

  function keyDown(event) {
    if (!enabled || !available || event.target !== osd || event.defaultPrevented || event.isComposing
      || event.ctrlKey || event.metaKey || event.altKey || document.querySelector(DIALOG)) return;
    if (event.key === '+' || event.key === '=' || event.key === '-') {
      view = zoomAt(view, view.scale * (event.key === '-' ? 1 / 1.25 : 1.25),
        { x: size.width / 2, y: size.height / 2 }, size, image);
    } else if (event.key === '0') {
      stopGesture();
      view = DEFAULT_VIEW;
    } else if (Object.hasOwn(ARROWS, event.key)) {
      const [x, y] = ARROWS[event.key];
      const step = event.shiftKey ? 100 : 40;
      view = panZoom(view, { x: x * step, y: y * step }, size, image);
    } else return;
    event.preventDefault();
    event.stopPropagation();
    render();
  }

  button.addEventListener('click', toggle, { signal });
  button.addEventListener('keydown', event => {
    if (event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    toggle();
  }, { signal });
  reset.addEventListener('click', () => {
    resetView();
    osd.focus({ preventScroll: true });
  }, { signal });
  minimap.addEventListener('pointerdown', event => event.stopPropagation(), { signal });

  const capture = { signal, capture: true };
  document.addEventListener('wheel', wheel, { ...capture, passive: false });
  document.addEventListener('pointerdown', pointerDown, capture);
  document.addEventListener('pointermove', pointerMove, capture);
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    document.addEventListener(event, pointerEnd, capture);
  }
  document.addEventListener('click', suppressDragClick, capture);
  document.addEventListener('dblclick', suppressDragClick, capture);
  document.addEventListener('keydown', keyDown, capture);
  window.addEventListener('blur', stopGesture, { signal });

  for (const event of ['loadedmetadata', 'resize', 'error']) video.addEventListener(event, measure, { signal });
  for (const event of ['loadeddata', 'seeked', 'timeupdate']) {
    video.addEventListener(event, () => drawPreview(), { signal });
  }
  video.addEventListener('emptied', () => {
    enabled = false;
    resetView();
    measure();
  }, { signal });
  watchNativePicture(video, measure, signal);
  const resizeObserver = new ResizeObserver(measure);
  resizeObserver.observe(stage);
  resizeObserver.observe(controls);
  const styleObserver = new MutationObserver(measure);
  styleObserver.observe(video, { attributes: true, attributeFilter: ['class', 'style'] });
  styleObserver.observe(stage, { childList: true });
  measure();

  return () => {
    lifetime.abort();
    resizeObserver.disconnect();
    styleObserver.disconnect();
    enabled = false;
    syncControls();
    resetView();
    minimap.remove();
    button.remove();
  };
}

if (!window[INSTALL_KEY]) {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.append(style);
  const stopWatching = watchPlayerView(mount);
  window[INSTALL_KEY] = () => {
    stopWatching();
    style.remove();
    delete window[INSTALL_KEY];
  };
}
