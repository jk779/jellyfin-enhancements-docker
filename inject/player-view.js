const OSD = '#videoOsdPage';
const VIDEO = '.videoPlayerContainer > video.htmlvideoplayer';
const SETTINGS = '.videoOsdBottom-maincontrols .btnVideoOsdSettings';
const PLAYER_NODES = `${OSD}, .videoPlayerContainer, video.htmlvideoplayer, .btnVideoOsdSettings`;

export function isPlayerVisible(element) {
  return element.isConnected && !element.closest('.hide, [hidden]');
}

export function watchPlayerView(mount) {
  let player;

  function sync() {
    const osd = [...document.querySelectorAll(OSD)].find(isPlayerVisible);
    const video = [...document.querySelectorAll(VIDEO)].find(isPlayerVisible);
    const settings = osd?.querySelector(SETTINGS);
    if (player?.video === video && player?.osd === osd && player?.settings === settings) return;
    player?.destroy();
    player = video && settings ? { video, osd, settings, destroy: mount(video, osd, settings) } : undefined;
  }

  const observer = new MutationObserver(records => {
    const relevant = records.some(record => {
      if (record.type === 'attributes') return record.target.matches(PLAYER_NODES);
      return [...record.addedNodes, ...record.removedNodes].some(node => (
        node.nodeType === Node.ELEMENT_NODE && (node.matches(PLAYER_NODES) || node.querySelector(PLAYER_NODES))
      ));
    });
    if (relevant) sync();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden'] });
  sync();
  return () => {
    observer.disconnect();
    player?.destroy();
  };
}

export function usesNativePicture(video, surface) {
  const fullscreen = document.fullscreenElement ?? document.webkitFullscreenElement;
  return Boolean(fullscreen && !fullscreen.contains(surface))
    || document.pictureInPictureElement === video
    || video.webkitDisplayingFullscreen === true
    || Boolean(video.webkitPresentationMode && video.webkitPresentationMode !== 'inline')
    // The browser paints native captions on the video surface itself.
    || Array.from(video.textTracks).some(track => (
      track.mode === 'showing' && (track.kind === 'subtitles' || track.kind === 'captions')
    ));
}

export function watchNativePicture(video, update, signal) {
  document.addEventListener('fullscreenchange', update, { signal });
  document.addEventListener('webkitfullscreenchange', update, { signal });
  for (const event of ['enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged', 'webkitbeginfullscreen', 'webkitendfullscreen']) {
    video.addEventListener(event, update, { signal });
  }
  for (const event of ['addtrack', 'removetrack', 'change']) {
    video.textTracks.addEventListener(event, update, { signal });
  }
}
