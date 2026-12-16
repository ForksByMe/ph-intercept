// Reuse the standard renderer controls and the single-player browser preference.
window.initFleetBackground = function (dialog) {
  const background = dialog?.querySelector('#fleet-background');
  const sky = dialog?.querySelector('#fleet-sky');
  if (!background || !sky) return;
  const canvas = document.getElementById('starfield');
  const image = document.getElementById('bg-image');
  const cfg = window.BG_CONFIG || {};
  const presets = window.SKY_PRESETS || {};
  let saved;
  try { saved = JSON.parse(localStorage.getItem('ph_bg')); } catch {}

  const modes = ['starfield', 'nebula', 'outrun', 'dark'];
  const custom = new Option('Custom', 'image');
  background.replaceChildren(...modes.map(key => new Option(key[0].toUpperCase() + key.slice(1), key)), custom);
  const labels = { summer_triangle: 'Summer Triangle', orion: 'Orion',
                   scorpius: 'Scorpius', southern_cross: 'Southern Cross' };
  const regions = Object.keys(labels).filter(key =>
    Number.isFinite(presets[key]?.ra) && Number.isFinite(presets[key]?.dec));
  sky.replaceChildren(...regions.map(key => new Option(labels[key], key)));
  sky.value = regions.includes(saved?.preset) ? saved.preset : cfg.sky_preset;
  if (!sky.value && regions.length) sky.value = regions[0];
  if (!canvas || typeof window.applyBgMode !== 'function') {
    background.disabled = sky.disabled = true;
    return;
  }

  // Only the server-configured <img> can supply Custom. Never read a URL from storage.
  const hasImage = Boolean(cfg.bg_image && image?.getAttribute('src'));
  let wanted = modes.includes(saved?.mode) || (saved?.mode === 'image' && hasImage)
    ? saved.mode : cfg.bg_mode;

  function apply() {
    custom.disabled = !(hasImage && image.complete && image.naturalWidth);
    const showImage = wanted === 'image' && !custom.disabled;
    const mode = showImage || modes.includes(wanted) ? wanted : 'starfield';
    background.value = mode;
    const region = presets[sky.value];
    sky.disabled = mode !== 'starfield' || !region || typeof window.applySkyPreset !== 'function';
    try {
      window.applyBgMode(mode);
      if (!sky.disabled) window.applySkyPreset(region.ra, region.dec);
    } catch {
      background.disabled = sky.disabled = true;
    }
    if (image) image.hidden = !showImage;
    canvas.hidden = showImage;
  }

  function change() {
    wanted = background.value;
    apply();
    try { localStorage.setItem('ph_bg', JSON.stringify({ mode: background.value, preset: sky.value })); } catch {}
  }
  background.addEventListener('change', change);
  sky.addEventListener('change', change);
  if (hasImage) {
    image.addEventListener('load', apply);
    image.addEventListener('error', apply);
  }
  apply();
};
