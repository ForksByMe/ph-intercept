// The sky catalog stays at infinity. Only nearby dust and stars show parallax.
// The fleet calls this from its existing animation loop, in elapsed flight seconds.
window.createFleetFlight = function (canvas) {
  const ctx = canvas.getContext('2d');
  const stars = [];
  let clouds, width, height, dpr;
  const colors = ['#9fcaff', '#a8e8ff', '#fff1db', '#d2c8ff', '#ffffff'];

  // Cache a small, tileable volume slice. Generate texture detail only on first
  // entry to Nebula, never at the physical resolution of the display.
  function mist() {
    const tile = document.createElement('canvas');
    const n = tile.width = tile.height = 256;
    const c = tile.getContext('2d');
    const image = c.createImageData(n, n);
    const density = new Float32Array(n * n);
    for (let cells = 4; cells <= 128; cells *= 2) {
      const field = Float32Array.from({ length: cells * cells }, () => Math.random() - .5);
      const weight = Math.pow(4 / cells, .72);
      for (let y = 0; y < n; y++) {
        const v = y * cells / n, j = Math.floor(v);
        const row = j * cells, next = (j + 1) % cells * cells;
        const fy = v - j, b = fy * fy * (3 - 2 * fy);
        for (let x = 0; x < n; x++) {
          const u = x * cells / n, i = Math.floor(u), k = (i + 1) % cells;
          const fx = u - i, a = fx * fx * (3 - 2 * fx);
          const upper = field[row+i] * (1-a) + field[row+k] * a;
          const lower = field[next+i] * (1-a) + field[next+k] * a;
          density[y*n+x] += (upper * (1-b) + lower * b) * weight;
        }
      }
    }
    for (let i = 0; i < density.length; i++) {
      const v = density[i], filament = Math.exp(-Math.abs(v - .14) * 10);
      image.data[4*i] = 92 + v * 135;
      image.data[4*i+1] = 64 + filament * 75 - v * 45;
      image.data[4*i+2] = 235;
      image.data[4*i+3] = 115 * Math.max(0, v + .25) + 60 * filament;
    }
    c.putImageData(image, 0, 0);
    return tile;
  }

  function nebula(t, turn) {
    clouds ??= [mist(), mist()];
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (let i = 0; i < clouds.length; i++) {
      // Each plane has its own distance and lateral speed. Repeat at its edges.
      const size = Math.max(width, height) * (i ? .84 : 1.52);
      const x = (t * (.014 + i * .019) + turn * (.03 + i * .05)) % 1;
      const y = (t * (.009 + i * .012) + .1 * i) % 1;
      ctx.globalAlpha = i ? .39 : .52;
      for (let left = Math.round(-x * size) - Math.ceil(size); left < width; left += Math.ceil(size)) {
        for (let top = Math.round(y * size) - Math.ceil(size); top < height; top += Math.ceil(size)) {
          ctx.drawImage(clouds[i], left, top, Math.ceil(size), Math.ceil(size));
        }
      }
    }
    ctx.restore();
  }

  return function draw(widthPx, heightPx, time, turn, speed) {
    const mode = window._bgMode;
    if (!speed || (mode !== 'nebula' && mode !== 'starfield')) {
      if (!canvas.hidden) {
        ctx.clearRect(0, 0, width, height);
        canvas.hidden = true;
      }
      return;
    }
    canvas.hidden = false;
    const ratio = Math.min(1.5, window.devicePixelRatio || 1);
    if (width !== widthPx || height !== heightPx || dpr !== ratio) {
      width = widthPx;
      height = heightPx;
      dpr = ratio;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      stars.length = 0;
      const count = Math.min(1350, Math.max(340, width * height / 1050));
      for (let i = 0; i < count; i++) {
        stars.push({ x: Math.random() - .5, y: Math.random() - .35, z: Math.random(),
          glow: Math.random() ** 2, color: colors[i % colors.length] });
      }
    }
    ctx.clearRect(0, 0, width, height);
    if (mode === 'nebula') nebula(time, turn);

    // Perspective projection from a moving camera. Fade at the far and near
    // planes so recycling a star never creates a bright pop in the centre.
    const cx = width * .5, cy = height * .35;
    for (const star of stars) {
      const z = 1.48 - ((star.z + time * .064) % 1) * 1.44;
      const dx = (star.x - turn * .045) * width / z;
      const dy = star.y * height / z;
      const x = cx + dx, y = cy + dy;
      if (x < -5 || x > width + 5 || y < -5 || y > height + 5) continue;
      const near = 1.48 - z;
      const r = Math.min(2.5, (.55 + star.glow * .85) / Math.sqrt(z));
      ctx.globalAlpha = Math.min(.95, near * 2.3, (z - .04) * 6) * (.22 + star.glow * .75);
      ctx.fillStyle = star.color;
      ctx.fillRect(x - r/2, y - r/2, r, r);
      if (z < .62 && star.glow > .27) {
        const length = Math.min(.048, .004 * speed / z);
        ctx.strokeStyle = star.color;
        ctx.lineWidth = r * .55;
        ctx.globalAlpha *= .56;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - dx * length, y - dy * length);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  };
};
