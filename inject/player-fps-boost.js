import { createFpsBoost, FPS_BOOST_QUALITIES, normalizeFpsBoostQuality } from './fps-boost/index.js';
import { framegenModel } from './fps-boost/framegen/model.js';

const INSTALL_KEY = '__tmJellyfinFpsBoost';
const STORAGE_KEY = 'jellyfin.fpsBoost';
const OSD = '#videoOsdPage';
const VIDEO = '.videoPlayerContainer > video.htmlvideoplayer';
const SETTINGS = '.videoOsdBottom-maincontrols .btnVideoOsdSettings';
const PLAYER_NODES = `${OSD}, .videoPlayerContainer, video.htmlvideoplayer, .btnVideoOsdSettings`;
const HIDDEN = '.hide, [hidden]';

const CSS = `
  .tm-fps-button { font-weight: 700; }
  .tm-fps-button[data-enabled] { color: var(--theme-primary-color, #81d7ff); }

  .tm-fps-canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    visibility: hidden;
  }
  .tm-fps-presenting > .tm-fps-canvas { visibility: visible; }
  .tm-fps-presenting > .libassjs-canvas-parent { z-index: 1; }

  .tm-fps-menu {
    position: fixed;
    inset: auto;
    box-sizing: border-box;
    width: min(14rem, calc(100vw - 16px));
    margin: 0;
    padding: 0.4rem;
    overflow: auto;
    color: #fff;
    background: #262626;
    border: 1px solid #555;
    border-radius: 0.35rem;
    box-shadow: 0 0.4rem 1.4rem #0008;
  }
  .tm-fps-menu::backdrop { background: transparent; }
  .tm-fps-menu-title, .tm-fps-menu-note { margin: 0.4rem 0.6rem; font-size: 0.85rem; }
  .tm-fps-menu-note { color: #ccc; }
  .tm-fps-option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    min-height: 2.35rem;
    padding: 0.35rem 0.6rem;
    color: inherit;
    background: transparent;
    border: 0;
    border-radius: 0.2rem;
    font: inherit;
    text-align: start;
    cursor: pointer;
  }
  .tm-fps-option:hover:not(:disabled), .tm-fps-option:focus-visible { background: #ffffff20; }
  .tm-fps-option:disabled { opacity: 0.5; cursor: default; }
  .tm-fps-option[aria-pressed='true']::after { content: '✓'; }
  .tm-fps-debug-option { margin-top: 0.3rem; border-top: 1px solid #555; }

  .tm-fps-status {
    position: absolute;
    z-index: 2;
    top: calc(env(safe-area-inset-top, 0px) + 4.5rem);
    left: calc(env(safe-area-inset-left, 0px) + 0.75rem);
    max-width: calc(100% - 1.5rem);
    display: grid;
    justify-items: start;
    gap: 0.35rem;
    color: #f5f5f5;
    pointer-events: none;
    font: 0.8rem/1.4 system-ui, sans-serif;
    font-variant-numeric: tabular-nums;
  }
  .tm-fps-notice, .tm-fps-diagnostics {
    margin: 0;
    padding: 0.4rem 0.6rem;
    background: #111e;
    border: 1px solid #fff3;
    border-radius: 0.25rem;
  }
  .tm-fps-notice { color: #ffdf98; }
  .tm-fps-diagnostics { display: grid; grid-template-columns: auto auto; gap: 0.12rem 0.85rem; }
  .tm-fps-diagnostics dt { color: #ccc; }
  .tm-fps-diagnostics dd { margin: 0; }
  .tm-fps-status [hidden] { display: none; }
`;

function loadPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return { quality: normalizeFpsBoostQuality(saved?.quality), debug: saved?.debug === true };
  } catch {
    return { quality: 0, debug: false };
  }
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function useNativePicture(video, canvas) {
  const fullscreen = document.fullscreenElement ?? document.webkitFullscreenElement;
  return Boolean(fullscreen && !fullscreen.contains(canvas))
    || document.pictureInPictureElement === video
    || Boolean(video.webkitPresentationMode && video.webkitPresentationMode !== 'inline')
    // The browser paints native captions on the video surface itself.
    || Array.from(video.textTracks).some(track => (
      track.mode === 'showing' && (track.kind === 'subtitles' || track.kind === 'captions')
    ));
}

function metric(value, unit = '') {
  return value == null ? '—' : `${value.toFixed(1)}${unit}`;
}

function createStatusOverlay() {
  const overlay = element('div', 'tm-fps-status');
  const notice = element('p', 'tm-fps-notice');
  notice.setAttribute('role', 'status');
  const noticeText = notice.appendChild(document.createTextNode(''));
  const diagnostics = element('dl', 'tm-fps-diagnostics');
  diagnostics.setAttribute('aria-label', 'FPS boost diagnostics');
  const rows = [
    'FPS boost', 'Source → GPU output', 'Inference resolution', 'Picture buffer',
    'Dropped/skipped frames', 'GPU queue timing', 'GPU prep/gen timing', 'GPU utilization',
  ].map(label => {
    const term = element('dt', '', label);
    const definition = document.createElement('dd');
    const text = definition.appendChild(document.createTextNode(''));
    diagnostics.append(term, definition);
    return { term, definition, text };
  });
  overlay.append(notice, diagnostics);

  return {
    overlay,
    update(status, preferences, nativePicture) {
      const state = nativePicture && preferences.quality ? 'Native' : status.state;
      const detailed = preferences.debug && state !== 'Off' && state !== 'Native';
      const showWarning = status.active && status.performanceWarning;
      let message = status.message;
      if (showWarning && !message) {
        message = 'FPS boost is running below target.';
        if (status.quality > 288) message += ' Try a lower quality.';
      }
      notice.hidden = !message;
      if (noticeText.data !== message) noticeText.data = message;
      diagnostics.hidden = !preferences.debug;
      if (!preferences.debug) return;

      const quality = FPS_BOOST_QUALITIES[status.quality];
      const values = [detailed && status.quality ? `${state} (${quality})` : state];
      if (detailed) values.push(
        `${metric(status.sourceFps || null)} → ${metric(status.outputFps, ' fps')}`,
        status.inferenceWidth ? `${status.inferenceWidth} × ${status.inferenceHeight}` : '—',
        metric(status.delayMs, ' ms'),
        `${status.droppedFrames} / ${status.skippedFrames}`,
        metric(status.gpuWaitMs, ' ms'),
        `${metric(status.gpuPrepMs, ' ms')} / ${metric(status.gpuInterpolationMs, ' ms')}`,
        status.gpuLoad == null ? '—' : `~${metric(status.gpuLoad, '%')}`,
      );
      rows.forEach(({ term, definition, text }, index) => {
        const value = values[index];
        term.hidden = definition.hidden = value === undefined;
        if (value !== undefined && text.data !== value) text.data = value;
      });
    },
  };
}

function createControls(settings, osd, supported, updatePreferences) {
  const button = element('button', 'tm-fps-button autoSize paper-icon-button-light', 'FPS');
  button.type = 'button';
  button.setAttribute('aria-label', 'FPS boost');
  button.setAttribute('aria-haspopup', 'dialog');
  const menu = element('dialog', 'tm-fps-menu');
  menu.setAttribute('aria-label', 'FPS boost quality');
  menu.append(element('p', 'tm-fps-menu-title', 'FPS boost · 60 fps target'));

  const choices = Object.entries(FPS_BOOST_QUALITIES).map(([value, label]) => {
    const quality = Number(value);
    const option = element('button', 'tm-fps-option', label);
    option.type = 'button';
    option.disabled = Boolean(quality && !supported);
    option.addEventListener('click', () => {
      updatePreferences({ quality });
      menu.close();
    });
    menu.append(option);
    return { quality, option };
  });
  if (!supported) menu.append(element('p', 'tm-fps-menu-note', 'FPS boost requires WebGPU and video frame callbacks.'));

  const debug = element('button', 'tm-fps-option tm-fps-debug-option', 'Diagnostics (Shift+D)');
  debug.type = 'button';
  debug.addEventListener('click', () => {
    updatePreferences({ toggleDebug: true });
    menu.close();
  });
  menu.append(debug);

  function openMenu() {
    if (menu.open) return;
    const rect = button.getBoundingClientRect();
    menu.style.right = `${Math.max(8, innerWidth - rect.right)}px`;
    menu.style.bottom = `${innerHeight - rect.top + 8}px`;
    menu.style.maxHeight = `${Math.max(48, rect.top - 16)}px`;
    menu.showModal();
    menu.querySelector('button[aria-pressed="true"]:enabled')?.focus({ preventScroll: true });
  }

  button.addEventListener('click', openMenu);
  button.addEventListener('keydown', event => {
    if (event.key !== ' ') return;
    event.stopPropagation();
    event.preventDefault();
    openMenu();
  });
  menu.addEventListener('pointerdown', event => event.stopPropagation());
  menu.addEventListener('keydown', event => event.stopPropagation());
  menu.addEventListener('wheel', event => event.stopPropagation());
  menu.addEventListener('click', event => {
    if (event.target === menu) {
      const rect = menu.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom) menu.close();
    }
  });

  settings.before(button);
  osd.append(menu);
  return {
    update({ quality, debug: showDebug }) {
      button.title = quality ? `FPS boost (${FPS_BOOST_QUALITIES[quality]})` : 'FPS boost';
      button.toggleAttribute('data-enabled', Boolean(quality));
      for (const choice of choices) choice.option.setAttribute('aria-pressed', String(choice.quality === quality));
      debug.setAttribute('aria-pressed', String(showDebug));
    },
    destroy() {
      if (menu.open) menu.close();
      menu.remove();
      button.remove();
    },
  };
}

function mount(video, osd, settings, preferences, updatePreferences) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const container = video.parentElement;
  const canvas = element('canvas', 'tm-fps-canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const supported = Boolean(navigator.gpu && video.requestVideoFrameCallback && video.cancelVideoFrameCallback);
  const controls = createControls(settings, osd, supported, updatePreferences);
  const statusOverlay = createStatusOverlay();
  video.after(canvas);
  container.append(statusOverlay.overlay);

  let nativePicture = useNativePicture(video, canvas);
  let status;
  function render() {
    container.classList.toggle('tm-fps-presenting', !nativePicture && status.active);
    statusOverlay.update(status, preferences, nativePicture);
  }

  const boost = createFpsBoost(video, canvas, {
    quality: nativePicture ? 0 : preferences.quality,
    model: framegenModel,
    onStatus(nextStatus) {
      status = nextStatus;
      render();
    },
  });

  function syncPictureMode() {
    nativePicture = useNativePicture(video, canvas);
    boost.setQuality(nativePicture ? 0 : preferences.quality);
    render();
  }

  function updateLayout() {
    const { objectFit, objectPosition, filter } = getComputedStyle(video);
    Object.assign(canvas.style, { objectFit, objectPosition, filter });
  }

  const styleObserver = new MutationObserver(updateLayout);
  styleObserver.observe(video, { attributes: true, attributeFilter: ['style', 'class'] });
  updateLayout();
  document.addEventListener('fullscreenchange', syncPictureMode, { signal });
  for (const event of ['enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged']) {
    video.addEventListener(event, syncPictureMode, { signal });
  }
  for (const event of ['addtrack', 'removetrack', 'change']) {
    video.textTracks.addEventListener(event, syncPictureMode, { signal });
  }
  controls.update(preferences);
  boost.setDiagnostics(preferences.debug);

  return {
    video, osd, settings,
    update() {
      controls.update(preferences);
      boost.setDiagnostics(preferences.debug);
      syncPictureMode();
    },
    destroy() {
      lifetime.abort();
      styleObserver.disconnect();
      boost.destroy();
      container.classList.remove('tm-fps-presenting');
      canvas.remove();
      statusOverlay.overlay.remove();
      controls.destroy();
    },
  };
}

function install() {
  const preferences = loadPreferences();
  const lifetime = new AbortController();
  const style = element('style', '', CSS);
  document.head.append(style);
  let player;

  function updatePreferences({ quality = preferences.quality, toggleDebug = false }) {
    preferences.quality = quality;
    if (toggleDebug) preferences.debug = !preferences.debug;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      // Keep the session usable when storage is unavailable.
    }
    player?.update();
  }

  function syncPlayer() {
    const osd = [...document.querySelectorAll(OSD)].find(node => !node.closest(HIDDEN));
    const video = [...document.querySelectorAll(VIDEO)].find(node => !node.closest(HIDDEN));
    const settings = osd?.querySelector(SETTINGS);
    if (player?.video === video && player?.osd === osd && player?.settings === settings) return;
    player?.destroy();
    player = video && settings ? mount(video, osd, settings, preferences, updatePreferences) : undefined;
  }

  const observer = new MutationObserver(records => {
    const relevant = records.some(record => {
      if (record.type === 'attributes') return record.target.matches(PLAYER_NODES);
      return [...record.addedNodes, ...record.removedNodes].some(node => (
        node.nodeType === Node.ELEMENT_NODE && (node.matches(PLAYER_NODES) || node.querySelector(PLAYER_NODES))
      ));
    });
    if (relevant) syncPlayer();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden'] });

  document.addEventListener('keydown', event => {
    if (!event.shiftKey || event.key.toLowerCase() !== 'd' || event.repeat || event.defaultPrevented
      || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!player || !player.video.isConnected || player.osd.closest(HIDDEN)
      || event.target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
      || document.querySelector('.dialogContainer .dialog.opened, dialog[open]:not(.tm-fps-menu)')) return;
    event.preventDefault();
    event.stopPropagation();
    updatePreferences({ toggleDebug: true });
  }, { capture: true, signal: lifetime.signal });

  syncPlayer();
  return () => {
    observer.disconnect();
    lifetime.abort();
    player?.destroy();
    style.remove();
    delete window[INSTALL_KEY];
  };
}

if (!window[INSTALL_KEY]) window[INSTALL_KEY] = install();
