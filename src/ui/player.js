const $ = (id) => document.getElementById(id);
const video = $('video');
const player = $('player');
const menu = $('menu');
const context = $('context');
const progress = $('progress');
const previewVideo = $('preview-video');

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((c) => c != null));
  return node;
}

function formatTime(sec) {
  if (!Number.isFinite(sec)) sec = 0;
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor(sec / 60) % 60;
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/* ---------- saved state ---------- */

const load = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));

const prefs = { volume: 1, muted: false, autoplay: true, ambient: true, stable: false, cc: true, ccSize: 1, remaining: false, ...load('prefs', {}) };
const setPref = (key, value) => {
  prefs[key] = value;
  save('prefs', prefs);
};
let history = load('history', []); // newest first: { path, name, time, duration }

let current = null;      // description of the open video
let cues = [];           // active subtitle cues
let subtitlePath = null; // active subtitle file
let sleep = null;        // { label, timer } or { label, atEnd: true }
let fps = 0;

function rememberPosition() {
  if (!current || !(video.duration > 0) || video.duration === Infinity) return;
  const entry = { path: current.path, name: current.name, time: video.ended ? 0 : video.currentTime, duration: video.duration };
  history = [entry, ...history.filter((h) => h.path !== entry.path)].slice(0, 60);
  save('history', history);
}

/* ---------- opening videos ---------- */

let openToken = 0;

async function openVideo(path) {
  if (!path) return;
  const token = ++openToken;
  rememberPosition();
  const info = await host.describe(path);
  if (token !== openToken) return;
  if (info.error) {
    history = history.filter((h) => h.path !== path);
    save('history', history);
    if (current) toast(info.error);
    else {
      renderHome();
      alert(info.error);
    }
    return;
  }
  closePopups();
  cancelUpNext();
  current = info;
  fps = 0;
  const speed = video.playbackRate;
  $('home').hidden = true;
  player.hidden = false;
  $('error').hidden = true;
  document.title = info.fileName;
  $('title').textContent = info.name;
  previewVideo.removeAttribute('src');
  previewVideo.load();
  video.src = info.url;
  video.defaultPlaybackRate = speed;
  video.playbackRate = speed;
  $('prev').disabled = !sibling(-1);
  $('next').disabled = !sibling(1);
  await setSubtitle(info.subtitles[0] || null);
  if (token !== openToken) return;
  video.play().catch(() => {});
  wake();
}

const sibling = (step) => {
  const at = current.siblings.indexOf(current.path);
  return at < 0 ? undefined : current.siblings[at + step];
};
const goTo = (step) => {
  const path = current && sibling(step);
  if (path) openVideo(path);
};
const pickVideo = async () => openVideo(await host.pickVideo());

function goHome() {
  rememberPosition();
  openToken++;
  closePopups();
  cancelUpNext();
  if (document.fullscreenElement) document.exitFullscreen();
  if (document.pictureInPictureElement) document.exitPictureInPicture();
  current = null;
  for (const v of [video, previewVideo]) {
    v.removeAttribute('src');
    v.load();
  }
  $('spinner').hidden = true;
  player.hidden = true;
  $('home').hidden = false;
  document.title = 'Local Player';
  renderHome();
}

function renderHome() {
  const recent = history.slice(0, 24);
  $('recent').hidden = !recent.length;
  $('empty').hidden = recent.length > 0;
  $('recent-grid').replaceChildren(...recent.map((h) => {
    const img = el('img');
    img.alt = '';
    img.hidden = true;
    host.thumbnail(h.path).then((src) => {
      if (src) {
        img.src = src;
        img.hidden = false;
      }
    });
    const seen = el('div', 'seen');
    seen.style.width = `${(h.time / h.duration) * 100}%`;
    const card = el('button', 'card',
      el('div', 'thumb', img, el('span', 'length', formatTime(h.duration)), seen),
      el('div', 'name', h.name));
    card.title = h.path;
    card.onclick = () => openVideo(h.path);
    return card;
  }));
}

/* ---------- playback actions ---------- */

function togglePlay(showBezel = true) {
  if (!current || !$('error').hidden) return;
  if (video.paused || video.ended) {
    cancelUpNext();
    video.play().catch(() => {});
    if (showBezel) bezel('play');
  } else {
    video.pause();
    if (showBezel) bezel('pause');
  }
}

function seekTo(time) {
  if (!Number.isFinite(video.duration)) return;
  cancelUpNext();
  video.currentTime = clamp(time, 0, video.duration);
  renderTime();
}

let rippleTotal = 0;
let rippleSide = null;
let rippleTimer = 0;
function seekBy(delta) {
  if (!Number.isFinite(video.duration)) return;
  seekTo(video.currentTime + delta);
  const side = delta < 0 ? 'left' : 'right';
  rippleTotal = side === rippleSide ? rippleTotal + Math.abs(delta) : Math.abs(delta);
  rippleSide = side;
  for (const node of document.querySelectorAll('.ripple')) {
    const on = node.classList.contains(side);
    node.classList.toggle('on', on);
    if (on) node.querySelector('b').textContent = `${rippleTotal} seconds`;
  }
  clearTimeout(rippleTimer);
  rippleTimer = setTimeout(() => {
    rippleSide = null;
    document.querySelectorAll('.ripple').forEach((n) => n.classList.remove('on'));
  }, 650);
}

function setVolume(value, showOsd = true) {
  video.volume = clamp(Math.round(value * 100) / 100, 0, 1);
  video.muted = video.volume === 0;
  if (showOsd) osd(`${Math.round(video.volume * 100)}%`);
}

function toggleMute() {
  if (video.muted && video.volume === 0) video.volume = 0.5;
  video.muted = !video.muted;
  bezel(video.muted ? 'muted' : 'volume');
}

const MIN_SPEED = 0.25;
const MAX_SPEED = 4;
function setSpeed(value, showOsd = true) {
  const rate = clamp(Math.round(value * 100) / 100, MIN_SPEED, MAX_SPEED);
  video.defaultPlaybackRate = rate;
  video.playbackRate = rate;
  if (showOsd) osd(`${rate}x`);
}

// Holding the mouse button or Space plays at 2x until released, as on YouTube.
let boostFrom = 0;
let boostTimer = 0;
let boostWasPaused = false;
function armBoost() {
  clearTimeout(boostTimer);
  boostTimer = setTimeout(() => {
    boostFrom = video.playbackRate;
    boostWasPaused = video.paused;
    video.playbackRate = 2;
    if (boostWasPaused) video.play().catch(() => {});
    osd('2x speed', true);
  }, 500);
}
function releaseBoost() {
  clearTimeout(boostTimer);
  if (!boostFrom) return false;
  video.playbackRate = boostFrom;
  if (boostWasPaused) video.pause();
  boostFrom = 0;
  $('osd').classList.remove('on');
  return true;
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else player.requestFullscreen();
}

async function togglePip() {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else await video.requestPictureInPicture();
  } catch {
    toast('The miniplayer is not available for this video.');
  }
}

function stepFrame(dir) {
  if (video.paused) seekTo(video.currentTime + dir / (fps || 30));
}

function toggleLoop() {
  video.loop = !video.loop;
  toast(video.loop ? 'Loop is on' : 'Loop is off');
}

/* ---------- on-screen feedback ---------- */

function bezel(name) {
  const node = $('bezel');
  node.classList.remove('go');
  node.replaceChildren(icon(name));
  void node.offsetWidth; // restart the animation
  node.classList.add('go');
}

let osdTimer = 0;
function osd(text, sticky = false) {
  $('osd').textContent = text;
  $('osd').classList.add('on');
  clearTimeout(osdTimer);
  if (!sticky) osdTimer = setTimeout(() => $('osd').classList.remove('on'), 900);
}

let toastTimer = 0;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 3000);
}

let idleTimer = 0;
function wake() {
  player.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(goIdle, 2800);
}
function goIdle() {
  const busy = video.paused || dragging || !menu.hidden || !context.hidden || !$('shortcuts').hidden
    || document.querySelector('#bottom .pill:hover, #bottom button:hover, #progress:hover, #top button:hover');
  if (!busy) {
    player.classList.add('idle');
    $('tip').classList.remove('on');
  }
}

/* ---------- control bar ---------- */

function setButton(id, iconName, label, tip) {
  const button = $(id);
  if (button.dataset.now !== iconName) {
    button.dataset.now = iconName;
    button.replaceChildren(icon(iconName));
  }
  button.setAttribute('aria-label', label);
  button.dataset.tip = tip;
}

function renderPlay() {
  if (video.ended) setButton('play', 'replay', 'Replay', 'Replay');
  else if (video.paused) setButton('play', 'play', 'Play', 'Play (K)');
  else setButton('play', 'pause', 'Pause', 'Pause (K)');
}

function renderVolume() {
  const level = video.muted ? 0 : video.volume;
  setButton('mute', level === 0 ? 'muted' : level < 0.5 ? 'volumeLow' : 'volume',
    video.muted ? 'Unmute' : 'Mute', video.muted ? 'Unmute (M)' : 'Mute (M)');
  fillRange($('volume-range'), level);
}

function fillRange(input, value) {
  input.value = value;
  input.style.setProperty('--fill', `${((value - input.min) / (input.max - input.min)) * 100}%`);
}

let dragging = false;
function renderTime() {
  const { duration, currentTime } = video;
  const ratio = duration > 0 && duration !== Infinity ? currentTime / duration : 0;
  $('played').style.transform = `scaleX(${ratio})`;
  $('knob').style.left = `${ratio * 100}%`;
  $('time').textContent = prefs.remaining
    ? `-${formatTime(duration - currentTime)} / ${formatTime(duration)}`
    : `${formatTime(currentTime)} / ${formatTime(duration)}`;
  progress.setAttribute('aria-valuemax', Math.floor(duration) || 0);
  progress.setAttribute('aria-valuenow', Math.floor(currentTime));
  progress.setAttribute('aria-valuetext', `${formatTime(currentTime)} of ${formatTime(duration)}`);
}

function renderBuffered() {
  let end = 0;
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= video.currentTime + 0.1) end = Math.max(end, video.buffered.end(i));
  }
  $('buffered').style.transform = `scaleX(${video.duration ? Math.min(1, end / video.duration) : 0})`;
}

function renderToggles() {
  $('autoplay').setAttribute('aria-checked', prefs.autoplay);
  $('autoplay').dataset.tip = `Autoplay next video is ${prefs.autoplay ? 'on' : 'off'}`;
  $('cc').classList.toggle('on', prefs.cc && cues.length > 0);
  player.classList.toggle('ambient', prefs.ambient);
}

/* progress bar: click, drag and hover preview */

let previewWanted = null;
function seekPreview() {
  if (previewWanted === null || previewVideo.seeking || previewVideo.readyState < 1) return;
  const time = previewWanted;
  previewWanted = null;
  previewVideo.currentTime = time;
}
previewVideo.addEventListener('loadedmetadata', seekPreview);
previewVideo.addEventListener('seeked', seekPreview);

function progressAt(e) {
  const box = progress.getBoundingClientRect();
  const x = clamp(e.clientX - box.left, 0, box.width);
  return { x, width: box.width, ratio: x / box.width };
}

progress.addEventListener('pointermove', (e) => {
  if (!Number.isFinite(video.duration)) return;
  const { x, width, ratio } = progressAt(e);
  const time = ratio * video.duration;
  if (!previewVideo.getAttribute('src') && current) previewVideo.src = current.url;
  previewWanted = time;
  seekPreview();
  $('preview').lastElementChild.textContent = formatTime(time);
  $('preview').style.left = `${clamp(x - 96, 0, width - 192)}px`;
  $('hovered').style.transform = `scaleX(${ratio})`;
  if (dragging) seekTo(time);
});
progress.addEventListener('pointerleave', () => { $('hovered').style.transform = 'scaleX(0)'; });

let resumeAfterDrag = false;
progress.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !Number.isFinite(video.duration)) return;
  progress.setPointerCapture(e.pointerId);
  resumeAfterDrag = !video.paused || video.ended;
  dragging = true;
  progress.classList.add('dragging');
  seekTo(progressAt(e).ratio * video.duration);
  video.pause();
});
const endDrag = () => {
  if (!dragging) return;
  dragging = false;
  progress.classList.remove('dragging');
  if (resumeAfterDrag) video.play().catch(() => {});
  wake();
};
progress.addEventListener('pointerup', endDrag);
progress.addEventListener('pointercancel', endDrag);

/* tooltips */
const tip = $('tip');
player.addEventListener('mouseover', (e) => {
  const target = e.target.closest('[data-tip]');
  tip.classList.toggle('on', Boolean(target) && menu.hidden);
  if (!target) return;
  tip.textContent = target.dataset.tip;
  tip.classList.toggle('below', Boolean(target.closest('#top')));
  const box = target.getBoundingClientRect();
  tip.style.left = `${clamp(box.left + box.width / 2 - tip.offsetWidth / 2, 8, innerWidth - tip.offsetWidth - 8)}px`;
});

/* ---------- subtitles ---------- */

async function setSubtitle(path) {
  subtitlePath = path;
  cues = [];
  if (path) {
    const text = await host.readSubtitle(path);
    if (subtitlePath !== path) return;
    cues = text ? parseSubtitles(text) : [];
    if (!cues.length) {
      subtitlePath = null;
      toast('No subtitles could be read from that file.');
    }
  }
  renderCaptions();
  renderToggles();
}

let shownCaption = '';
function renderCaptions() {
  const t = video.currentTime;
  const text = prefs.cc ? cues.filter((c) => c.start <= t && t < c.end).map((c) => c.text).join('\n') : '';
  if (text === shownCaption) return;
  shownCaption = text;
  $('captions').replaceChildren(...(text ? [el('span', '', text)] : []));
}

async function loadSubtitleFile(path) {
  if (!path) return;
  if (!current.subtitles.includes(path)) current.subtitles.push(path);
  setPref('cc', true);
  await setSubtitle(path);
}

async function toggleCaptions() {
  if (!cues.length) {
    toast('No subtitles loaded. Add a file from Settings > Subtitles.');
    return;
  }
  setPref('cc', !prefs.cc);
  renderCaptions();
  renderToggles();
  toast(prefs.cc ? 'Subtitles on' : 'Subtitles off');
}

/* ---------- stable volume (evens out loud and quiet parts) ---------- */

let audio = null;
function applyStableVolume() {
  if (!audio) {
    if (!prefs.stable) return;
    const ctx = new AudioContext();
    const compressor = new DynamicsCompressorNode(ctx, { threshold: -32, knee: 24, ratio: 6, attack: 0.01, release: 0.3 });
    compressor.connect(ctx.destination);
    audio = { ctx, compressor, source: ctx.createMediaElementSource(video) };
  }
  audio.source.disconnect();
  audio.source.connect(prefs.stable ? audio.compressor : audio.ctx.destination);
  audio.ctx.resume();
}

/* ---------- ambient glow and frame rate ---------- */

const glow = $('ambient').getContext('2d');
let glowAt = 0;
let lastFrame = null;
function onFrame(now, meta) {
  if (lastFrame && meta.presentedFrames === lastFrame.presentedFrames + 1) {
    const gap = meta.mediaTime - lastFrame.mediaTime;
    if (gap > 0.004 && gap < 0.2) fps = fps ? fps * 0.9 + (1 / gap) * 0.1 : 1 / gap;
  }
  lastFrame = meta;
  if (prefs.ambient && now - glowAt > 120) {
    glowAt = now;
    glow.drawImage(video, 0, 0, 32, 18);
  }
  video.requestVideoFrameCallback(onFrame);
}
video.requestVideoFrameCallback(onFrame);

/* ---------- sleep timer ---------- */

function setSleep(option) {
  clearTimeout(sleep?.timer);
  sleep = null;
  if (option === 'end') sleep = { label: 'End of video', atEnd: true };
  else if (option) {
    sleep = {
      label: `${option} minutes`,
      timer: setTimeout(() => {
        sleep = null;
        video.pause();
        cancelUpNext();
        toast('Sleep timer ended. Video paused.');
      }, option * 60000),
    };
  }
  toast(sleep ? `Sleep timer: ${sleep.label.toLowerCase()}` : 'Sleep timer off');
}

/* ---------- settings menu ---------- */

function row({ iconName, label, value, checked, toggle, arrow, action }) {
  const node = el('button', 'row',
    checked === undefined ? (iconName ? icon(iconName) : null) : checked ? icon('check') : el('span', 'slot'),
    el('span', 'label', label),
    value === undefined ? null : el('span', 'value', value),
    toggle === undefined ? null : el('span', 'switch'));
  if (toggle !== undefined) {
    node.setAttribute('role', 'switch');
    node.setAttribute('aria-checked', toggle);
  }
  if (arrow) {
    const chev = icon('right');
    chev.classList.add('chev');
    node.append(chev);
  }
  node.onclick = action;
  return node;
}

const menuHead = (label, back = 'main') => {
  const node = el('button', 'row menu-head', icon('left'), el('span', 'label', label));
  node.onclick = () => showMenu(back);
  return node;
};

const speedLabel = () => (video.playbackRate === 1 ? 'Normal' : `${video.playbackRate}x`);
const baseName = (path) => path.split(/[\\/]/).pop();

function qualityLabel() {
  // Name by the 16:9 equivalent, so a 1920x800 film is still "1080p".
  const lines = Math.max(Math.min(video.videoWidth, video.videoHeight), Math.round((Math.max(video.videoWidth, video.videoHeight) * 9) / 16));
  const step = [4320, 2160, 1440, 1080, 720, 480, 360, 240, 144].find((q) => lines >= q * 0.95) || lines;
  return video.videoWidth ? `${step}p` : 'Unknown';
}

const MENUS = {
  main: () => [
    row({ iconName: 'stable', label: 'Stable volume', toggle: prefs.stable, action: () => { setPref('stable', !prefs.stable); applyStableVolume(); showMenu('main'); } }),
    row({ iconName: 'ambient', label: 'Ambient mode', toggle: prefs.ambient, action: () => { setPref('ambient', !prefs.ambient); renderToggles(); showMenu('main'); } }),
    row({ iconName: 'cc', label: 'Subtitles', value: prefs.cc && subtitlePath ? baseName(subtitlePath) : 'Off', arrow: true, action: () => showMenu('subtitles') }),
    row({ iconName: 'sleep', label: 'Sleep timer', value: sleep ? sleep.label : 'Off', arrow: true, action: () => showMenu('sleep') }),
    row({ iconName: 'speed', label: 'Playback speed', value: speedLabel(), arrow: true, action: () => showMenu('speed') }),
    row({ iconName: 'quality', label: 'Quality', value: qualityLabel(), arrow: true, action: () => showMenu('quality') }),
  ],
  subtitles: () => [
    menuHead('Subtitles'),
    row({ label: 'Off', checked: !prefs.cc || !subtitlePath, action: () => { setPref('cc', false); renderCaptions(); renderToggles(); showMenu('main'); } }),
    ...current.subtitles.map((path) => row({
      label: baseName(path),
      checked: prefs.cc && path === subtitlePath,
      action: async () => { await loadSubtitleFile(path); showMenu('main'); },
    })),
    row({ label: 'Add subtitle file…', checked: false, action: async () => { closePopups(); await loadSubtitleFile(await host.pickSubtitle(current.path)); } }),
    row({ label: 'Text size', checked: false, value: `${prefs.ccSize * 100}%`, arrow: true, action: () => showMenu('ccsize') }),
  ],
  ccsize: () => [
    menuHead('Text size', 'subtitles'),
    ...[0.5, 0.75, 1, 1.5, 2].map((size) => row({
      label: `${size * 100}%`,
      checked: prefs.ccSize === size,
      action: () => { setPref('ccSize', size); applyCaptionSize(); showMenu('subtitles'); },
    })),
  ],
  sleep: () => [
    menuHead('Sleep timer'),
    row({ label: 'Off', checked: !sleep, action: () => { setSleep(null); showMenu('main'); } }),
    ...[10, 15, 20, 30, 45, 60].map((min) => row({
      label: `${min} minutes`,
      checked: sleep?.label === `${min} minutes`,
      action: () => { setSleep(min); showMenu('main'); },
    })),
    row({ label: 'End of video', checked: Boolean(sleep?.atEnd), action: () => { setSleep('end'); showMenu('main'); } }),
  ],
  speed: () => {
    const output = el('output');
    const range = el('input');
    Object.assign(range, { type: 'range', min: MIN_SPEED, max: MAX_SPEED, step: 0.05 });
    range.setAttribute('aria-label', 'Playback speed');
    const chips = el('div', 'chips', ...[0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3, 4].map((rate) => {
      const chip = el('button', '', String(rate));
      chip.onclick = () => change(rate);
      return chip;
    }));
    const refresh = () => {
      output.textContent = `${video.playbackRate.toFixed(2)}x`;
      fillRange(range, video.playbackRate);
      for (const chip of chips.children) chip.classList.toggle('on', Number(chip.textContent) === video.playbackRate);
    };
    const change = (rate) => {
      setSpeed(rate, false);
      refresh();
    };
    const nudge = (label, name, delta) => {
      const button = el('button', '', label);
      button.setAttribute('aria-label', name);
      button.onclick = () => change(video.playbackRate + delta);
      return button;
    };
    range.oninput = () => change(Number(range.value));
    refresh();
    return [
      menuHead('Playback speed'),
      el('div', 'speed', output,
        el('div', 'speed-slider', nudge('−', 'Slower', -0.05), range, nudge('+', 'Faster', 0.05)),
        chips),
    ];
  },
  quality: () => [
    menuHead('Quality'),
    row({ label: `${qualityLabel()} (original file, ${video.videoWidth}×${video.videoHeight})`, checked: true, action: () => showMenu('main') }),
  ],
};

function showMenu(page) {
  context.hidden = true;
  tip.classList.remove('on');
  menu.replaceChildren(...MENUS[page]());
  menu.hidden = false;
  menu.scrollTop = 0;
}

function closePopups() {
  menu.hidden = true;
  context.hidden = true;
  $('shortcuts').hidden = true;
}

const applyCaptionSize = () => $('captions').style.setProperty('--cc-size', prefs.ccSize);

/* ---------- right-click menu ---------- */

function showContext(x, y) {
  menu.hidden = true;
  const item = (iconName, label, action, extra = {}) => row({ iconName, label, ...extra, action: () => { closePopups(); action(); } });
  context.replaceChildren(
    item('loop', 'Loop', toggleLoop, { toggle: video.loop }),
    item('pip', 'Miniplayer', togglePip),
    item('folder', 'Show in folder', () => host.reveal(current.path)),
    item('keyboard', 'Keyboard shortcuts', showShortcuts),
    item('info', 'Stats for nerds', toggleStats),
  );
  context.hidden = false;
  context.style.left = `${clamp(x, 0, Math.max(0, innerWidth - context.offsetWidth))}px`;
  context.style.top = `${clamp(y, 0, Math.max(0, innerHeight - context.offsetHeight))}px`;
}

let statsTimer = 0;
function toggleStats() {
  const box = $('stats');
  box.hidden = !box.hidden;
  clearInterval(statsTimer);
  if (box.hidden) return;
  const draw = () => {
    if (!current) return;
    const q = video.getVideoPlaybackQuality();
    const rows = {
      File: current.fileName,
      Size: `${(current.size / 1048576).toFixed(1)} MB`,
      Resolution: `${video.videoWidth}×${video.videoHeight}${fps ? ` @ ${Math.round(fps)} fps` : ''}`,
      Viewport: `${innerWidth}×${innerHeight}`,
      Bitrate: video.duration > 0 ? `${((current.size * 8) / video.duration / 1e6).toFixed(2)} Mbps (average)` : '–',
      Frames: `${q.droppedVideoFrames} dropped of ${q.totalVideoFrames}`,
      Speed: `${video.playbackRate}x`,
      Volume: `${Math.round(video.volume * 100)}%${video.muted ? ' (muted)' : ''}`,
    };
    box.replaceChildren(...Object.entries(rows).flatMap(([k, v]) => [el('dt', '', k), el('dd', '', v)]));
  };
  draw();
  statsTimer = setInterval(draw, 500);
}

function showShortcuts() {
  closePopups();
  const list = [
    ['Play / pause', 'K or Space'], ['Back 5 seconds', '←'], ['Forward 5 seconds', '→'],
    ['Back 10 seconds', 'J'], ['Forward 10 seconds', 'L'], ['Volume up', '↑'], ['Volume down', '↓'],
    ['Mute', 'M'], ['Slower', '<'], ['Faster', '>'], ['2x while held', 'Hold Space or mouse'],
    ['Jump to 0%–90%', '0 – 9'], ['Start / end', 'Home / End'], ['Previous / next frame (paused)', ', / .'],
    ['Full screen', 'F'], ['Miniplayer', 'I'], ['Subtitles', 'C'],
    ['Next video in folder', 'Shift+N'], ['Previous video in folder', 'Shift+P'],
    ['Open video', 'Ctrl+O'], ['This list', '?'],
  ];
  const card = el('div', '', el('h2', '', 'Keyboard shortcuts'),
    el('dl', '', ...list.map(([what, keys]) => el('div', '', el('dt', '', what), el('dd', '', keys)))));
  $('shortcuts').replaceChildren(card);
  $('shortcuts').hidden = false;
}
$('shortcuts').onclick = () => { $('shortcuts').hidden = true; };

/* ---------- up next ---------- */

let upNextTimer = 0;
function startUpNext() {
  const path = sibling(1);
  if (!path) return;
  let left = 5;
  $('upnext-name').textContent = baseName(path);
  $('upnext-count').textContent = left;
  $('upnext').hidden = false;
  clearInterval(upNextTimer);
  upNextTimer = setInterval(() => {
    left--;
    $('upnext-count').textContent = left;
    if (left <= 0) goTo(1);
  }, 1000);
}
function cancelUpNext() {
  clearInterval(upNextTimer);
  $('upnext').hidden = true;
}

/* ---------- video events ---------- */

video.addEventListener('loadedmetadata', () => {
  lastFrame = null;
  if (video.duration === Infinity) {
    // Screen and browser recordings often lack a duration; seeking far ahead makes the engine find it.
    video.addEventListener('durationchange', () => { video.currentTime = 0; }, { once: true });
    video.currentTime = 1e9;
  } else {
    const seen = history.find((h) => h.path === current?.path);
    if (seen && seen.time > 10 && seen.time < video.duration - 15) {
      video.currentTime = seen.time;
      toast(`Resumed at ${formatTime(seen.time)}. Press 0 to start over.`);
    }
  }
  renderTime();
});
video.addEventListener('timeupdate', () => { renderTime(); renderCaptions(); });
video.addEventListener('durationchange', renderTime);
video.addEventListener('seeked', renderCaptions);
video.addEventListener('progress', renderBuffered);
video.addEventListener('timeupdate', renderBuffered);
video.addEventListener('play', () => { renderPlay(); wake(); audio?.ctx.resume(); });
video.addEventListener('pause', () => { renderPlay(); wake(); if (!dragging) rememberPosition(); });
video.addEventListener('waiting', () => { $('spinner').hidden = false; });
for (const name of ['playing', 'canplay', 'seeked', 'error']) video.addEventListener(name, () => { $('spinner').hidden = true; });
video.addEventListener('volumechange', () => {
  renderVolume();
  setPref('volume', video.volume);
  setPref('muted', video.muted);
});
video.addEventListener('ended', () => {
  renderPlay();
  rememberPosition();
  if (dragging) return;
  if (sleep?.atEnd) sleep = null;
  else if (prefs.autoplay) startUpNext();
});
video.addEventListener('error', () => {
  if (!current || !video.getAttribute('src')) return;
  $('error').firstElementChild.textContent = `Can't play ${current.fileName}\nIts format isn't supported, or the file is damaged. Converting it to MP4 (H.264) usually fixes this.`;
  $('error').hidden = false;
  player.classList.remove('idle');
});

// Tell the user when a file plays without sound because its audio can't be decoded (AC3, DTS) or is absent.
let audioCheckedFor = null;
video.addEventListener('timeupdate', () => {
  if (!current || audioCheckedFor === current.path || video.paused || video.currentTime < 2 || !video.webkitVideoDecodedByteCount) return;
  audioCheckedFor = current.path;
  if (video.webkitAudioDecodedByteCount === 0) toast('No playable audio track in this file.');
});

setInterval(() => { if (!video.paused) rememberPosition(); }, 5000);
addEventListener('beforeunload', rememberPosition);

/* ---------- mouse ---------- */

const hit = $('hit');
let closedPopup = false;
hit.addEventListener('pointerdown', (e) => {
  closedPopup = !menu.hidden || !context.hidden;
  closePopups();
  if (e.button === 0 && !closedPopup) {
    hit.setPointerCapture(e.pointerId);
    armBoost();
  }
});
hit.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || closedPopup) return;
  if (!releaseBoost()) togglePlay();
});
hit.addEventListener('pointercancel', releaseBoost);
hit.addEventListener('dblclick', toggleFullscreen);
player.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (e.target === hit) showContext(e.clientX, e.clientY);
});
player.addEventListener('pointermove', wake);
player.addEventListener('mouseleave', goIdle);
// Clicking a control must not take keyboard focus, or Space would press it again.
player.addEventListener('mousedown', (e) => { if (e.target.closest('button, #progress')) e.preventDefault(); });
player.addEventListener('pointerdown', (e) => {
  if (!menu.hidden && !e.target.closest('#menu, #settings')) menu.hidden = true;
  if (!context.hidden && !e.target.closest('#context')) context.hidden = true;
});

$('play').onclick = () => togglePlay(false);
$('prev').onclick = () => goTo(-1);
$('next').onclick = () => goTo(1);
$('mute').onclick = toggleMute;
$('volume-range').oninput = (e) => setVolume(Number(e.target.value), false);
$('volume-range').onchange = (e) => e.target.blur();
$('time').onclick = () => { setPref('remaining', !prefs.remaining); renderTime(); };
$('autoplay').onclick = () => { setPref('autoplay', !prefs.autoplay); renderToggles(); tip.textContent = $('autoplay').dataset.tip; };
$('cc').onclick = toggleCaptions;
$('settings').onclick = () => { if (menu.hidden) showMenu('main'); else menu.hidden = true; };
$('pip').onclick = togglePip;
$('fullscreen').onclick = toggleFullscreen;
$('open').onclick = $('home-open').onclick = $('error-open').onclick = pickVideo;
$('go-home').onclick = goHome;
$('upnext-cancel').onclick = cancelUpNext;
$('upnext-play').onclick = () => goTo(1);
$('make-default').onclick = async () => {
  const ok = await host.makeDefault();
  alert(ok
    ? 'Local Player is now in the "Open with" list, and a shortcut is on your desktop.\n\nTo open videos by double-click, choose Local Player for each video type in the Windows Settings page that just opened.'
    : 'Windows did not accept the change. You can still right-click a video, choose Open with > Choose another app, and pick Local Player.exe.');
};

const renderFullscreen = () => (document.fullscreenElement
  ? setButton('fullscreen', 'exitFullscreen', 'Exit full screen', 'Exit full screen (F)')
  : setButton('fullscreen', 'fullscreen', 'Full screen', 'Full screen (F)'));
document.addEventListener('fullscreenchange', renderFullscreen);

/* ---------- keyboard ---------- */

// Letters follow the printed key; digits also work unshifted on AZERTY keyboards.
function keyName(e) {
  const digit = /^Digit(\d)$/.exec(e.code);
  if (digit) return digit[1];
  if (e.key.length === 1 && e.key.charCodeAt(0) > 126 && /^Key/.test(e.code)) return e.code.slice(3).toLowerCase();
  return e.key.length === 1 ? e.key.toLowerCase() : e.key;
}

const KEYS = {
  k: () => togglePlay(),
  j: () => seekBy(-10),
  l: () => seekBy(10),
  ArrowLeft: () => seekBy(-5),
  ArrowRight: () => seekBy(5),
  ArrowUp: () => setVolume((video.muted ? 0 : video.volume) + 0.05),
  ArrowDown: () => setVolume((video.muted ? 0 : video.volume) - 0.05),
  m: toggleMute,
  f: toggleFullscreen,
  F11: toggleFullscreen,
  i: togglePip,
  c: toggleCaptions,
  '<': () => setSpeed(video.playbackRate - 0.25),
  '>': () => setSpeed(video.playbackRate + 0.25),
  ',': () => stepFrame(-1),
  '.': () => stepFrame(1),
  '?': () => showShortcuts(),
  Home: () => seekTo(0),
  End: () => seekTo(video.duration),
  MediaTrackNext: () => goTo(1),
  MediaTrackPrevious: () => goTo(-1),
};
const REPEATABLE = new Set(['j', 'l', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '<', '>', ',', '.']);

let spaceDown = false;
addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 'o') {
    e.preventDefault();
    pickVideo();
    return;
  }
  if (e.ctrlKey && !e.altKey || e.metaKey || (e.altKey && !e.ctrlKey) || !current) return;
  const key = keyName(e);
  if (key === 'Escape') {
    closePopups();
    cancelUpNext();
    return;
  }
  const focused = document.activeElement;
  if (focused?.tagName === 'BUTTON' && (key === ' ' || key === 'Enter')) return;
  if (focused?.type === 'range' && key.startsWith('Arrow')) return;
  if (key === ' ') {
    e.preventDefault();
    if (!e.repeat && $('error').hidden) {
      spaceDown = true;
      armBoost();
    }
    return;
  }
  let action = KEYS[key];
  if (e.shiftKey && key === 'n') action = () => goTo(1);
  if (e.shiftKey && key === 'p') action = () => goTo(-1);
  if (/^\d$/.test(key)) action = () => seekTo((video.duration * Number(key)) / 10);
  if (!action) return;
  e.preventDefault();
  if (e.repeat && !REPEATABLE.has(key)) return;
  action();
  wake();
});
addEventListener('keyup', (e) => {
  if (e.key !== ' ' || !spaceDown) return;
  spaceDown = false;
  if (!releaseBoost()) togglePlay();
});
addEventListener('blur', () => {
  spaceDown = false;
  releaseBoost();
});

/* ---------- drag and drop ---------- */

let dropTimer = 0;
addEventListener('dragover', (e) => {
  e.preventDefault();
  $('drop').classList.add('on');
  clearTimeout(dropTimer);
  dropTimer = setTimeout(() => $('drop').classList.remove('on'), 200);
});
addEventListener('drop', (e) => {
  e.preventDefault();
  const file = e.dataTransfer.files[0];
  if (!file) return;
  const path = host.pathOf(file);
  if (current && /\.(srt|vtt)$/i.test(path)) loadSubtitleFile(path);
  else openVideo(path);
});

/* ---------- start ---------- */

for (const node of document.querySelectorAll('[data-icon]')) node.append(icon(node.dataset.icon));
video.volume = prefs.volume;
video.muted = prefs.muted;
applyCaptionSize();
applyStableVolume();
renderPlay();
renderVolume();
renderToggles();
renderFullscreen();
renderTime();
renderHome();
navigator.mediaSession.setActionHandler('nexttrack', () => goTo(1));
navigator.mediaSession.setActionHandler('previoustrack', () => goTo(-1));
host.onOpen(openVideo);
host.initial().then(({ file, packaged }) => {
  $('make-default').hidden = !packaged;
  openVideo(file);
});
