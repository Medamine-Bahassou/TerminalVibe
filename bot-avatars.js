/* TerminalVibe Cute 8-Bit Painted Bot Character Avatar System
 *
 * Hand-crafted 16×16 pixel-art companion characters rendered as crisp,
 * run-length-compressed SVGs (shape-rendering="crispEdges") with:
 *  - Painterly 8-bit shading (deep outline, main tone, light bevel, shadow, rosy cheeks, eye glints)
 *  - 8 adorable character silhouettes (crt, visor, capsule, hex, cat, ghost, owl, cube)
 *  - 8 expressive pixel faces (happy, focused, curious, cool, wink, sleepy, alert, terminal)
 *  - 9 painted 8-bit accessories (none, antenna, halo, glasses, headphones, crown, sprout, bolt, beanie)
 *  - 8 theme-aware color palettes (CSS ANSI / accent tokens)
 *  - Cute 5-second stepped 8-bit idle animation (tiny pixel hop + happy blink + corner sparkle)
 *  - Custom uploaded image support in the same frame
 *
 * Exposed as window.TerminalVibeBots (vanilla IIFE, zero dependencies).
 */
(function () {
  'use strict';

  const SHAPES = [
    { id: 'crt', label: 'CRT Buddy' },
    { id: 'visor', label: 'Astro' },
    { id: 'capsule', label: 'Mochi' },
    { id: 'hex', label: 'Gem Bot' },
    { id: 'cat', label: 'Pixel Cat' },
    { id: 'ghost', label: 'Boo Sprite' },
    { id: 'owl', label: 'Chibi Owl' },
    { id: 'cube', label: 'Voxel' },
  ];

  const FACES = [
    { id: 'happy', label: 'Happy' },
    { id: 'focused', label: 'Focused' },
    { id: 'curious', label: 'Curious' },
    { id: 'cool', label: 'Shades' },
    { id: 'wink', label: 'Wink' },
    { id: 'sleepy', label: 'Cozy' },
    { id: 'alert', label: 'Sparkle' },
    { id: 'terminal', label: 'Prompt >_' },
  ];

  const ACCESSORIES = [
    { id: 'none', label: 'None' },
    { id: 'antenna', label: 'Antenna' },
    { id: 'halo', label: 'Halo' },
    { id: 'glasses', label: 'Glasses' },
    { id: 'headphones', label: 'Headset' },
    { id: 'crown', label: 'Crown' },
    { id: 'sprout', label: 'Sprout' },
    { id: 'bolt', label: 'Spark' },
    { id: 'beanie', label: 'Beanie' },
  ];

  const COLORS = [
    { id: 'cyan', label: 'Cyan', css: 'var(--ansi-cyan, #7dcfff)' },
    { id: 'blue', label: 'Blue', css: 'var(--ansi-blue, #7aa2f7)' },
    { id: 'violet', label: 'Violet', css: 'var(--ansi-magenta, #bb9af7)' },
    { id: 'emerald', label: 'Mint', css: 'var(--ansi-green, #9ece6a)' },
    { id: 'amber', label: 'Honey', css: 'var(--ansi-yellow, #e0af68)' },
    { id: 'coral', label: 'Peach', css: 'var(--ansi-red, #f7768e)' },
    { id: 'accent', label: 'Accent', css: 'var(--accent, #89b4fa)' },
    { id: 'mono', label: 'Cloud', css: 'var(--fg, #cdd6f4)' },
  ];

  const PRESETS = [
    { name: 'Sentinel', avatar: { shape: 'hex', face: 'focused', accessory: 'glasses', color: 'cyan' } },
    { name: 'Scout', avatar: { shape: 'owl', face: 'curious', accessory: 'antenna', color: 'amber' } },
    { name: 'Pulse', avatar: { shape: 'crt', face: 'terminal', accessory: 'bolt', color: 'emerald' } },
    { name: 'Architect', avatar: { shape: 'visor', face: 'cool', accessory: 'halo', color: 'violet' } },
    { name: 'Scribe', avatar: { shape: 'cat', face: 'happy', accessory: 'headphones', color: 'coral' } },
    { name: 'Daemon', avatar: { shape: 'ghost', face: 'wink', accessory: 'sprout', color: 'blue' } },
    { name: 'Voxel', avatar: { shape: 'cube', face: 'alert', accessory: 'beanie', color: 'accent' } },
    { name: 'Mochi', avatar: { shape: 'capsule', face: 'sleepy', accessory: 'crown', color: 'mono' } },
  ];

  const COLOR_MAP = Object.fromEntries(COLORS.map(c => [c.id, c.css]));

  // Pixel palette code → CSS class (all styled cleanly with theme tokens in workspace.css)
  const PIXEL_CLASS = {
    o: 'px-out',     // crisp dark 8-bit outline
    b: 'px-main',    // main painted body hue
    l: 'px-light',   // bright top-left painterly highlight
    s: 'px-shadow',  // deep bottom-right painted shade
    c: 'px-cream',   // warm painted cream faceplate (critter bots)
    f: 'px-screen',  // cozy dark retro screen (gadget bots)
    d: 'px-screen2', // subtle lower screen bezel / inner shade
    w: 'px-white',   // crisp white shine & eye sparkle
    p: 'px-blush',   // rosy cute pixel blush / inner ear
    a: 'px-gold',    // warm honey/gold accent (beak, crown, halo, bolt)
    g: 'px-leaf',    // fresh 8-bit leaf green (sprout)
    r: 'px-gem',     // cute ruby pixel jewel
    e: 'px-eye',     // primary eye pixel (dark on cream, glowing on screen)
    m: 'px-mouth',   // mouth pixel
    k: 'px-shade',   // dark sunglasses / frame pixel
  };

  // Shapes that use a dark retro screen (glowing eyes) vs warm painted cream faceplate (dark eyes).
  const SCREEN_SHAPES = new Set(['crt', 'visor', 'hex', 'cube']);

  // ── 8 Hand-Painted 16×16 Pixel-Art Character Sprites ──
  // Face zone is consistently centered at x=4..11, y=6..10 across all 8 sprites.
  const SHAPE_MAPS = {
    crt: [
      '................',
      '................',
      '................',
      '...oooooooooo...',
      '..olllllllllbo..',
      '..olffffffffbo..',
      '..obffffffffbo..',
      '..obffffffffbo..',
      '..obffffffffbo..',
      '..obffffffffbo..',
      '..obddddddddso..',
      '..osbbbbbbbsso..',
      '..osssssssssso..',
      '...ooossssooo...',
      '....oo....oo....',
      '................',
    ],
    visor: [
      '................',
      '................',
      '................',
      '....oooooooo....',
      '...ollwllllbo...',
      '..olbbbbbbbbbo..',
      '..obffffffffbo..',
      '.oobffffffffboo.',
      '.oobffffffffboo.',
      '..obffffffffbo..',
      '..obddddddddso..',
      '..osbbbbbbbsso..',
      '...osssssssso...',
      '....oo....oo....',
      '................',
      '................',
    ],
    capsule: [
      '................',
      '................',
      '................',
      '....oooooooo....',
      '...ollwllllbo...',
      '..olbbbbbbbbbo..',
      '..obccccccccbo..',
      '.oobccccccccboo.',
      '.oobccccccccboo.',
      '..obccccccccbo..',
      '..obccccccccso..',
      '..osbbbbbbbsso..',
      '...osssssssso...',
      '....oo....oo....',
      '................',
      '................',
    ],
    hex: [
      '................',
      '................',
      '................',
      '....oooooooo....',
      '...olllllllbo...',
      '..ollbbbbbbbbo..',
      '.oolffffffffboo.',
      '.oobffffffffboo.',
      '.oobffffffffboo.',
      '.oobffffffffboo.',
      '..obddddddddso..',
      '...osbbbbbsso...',
      '....osssssso....',
      '.....oo..oo.....',
      '................',
      '................',
    ],
    cat: [
      '................',
      '................',
      '..oo........oo..',
      '..olo.oooo.obo..',
      '..oplllllllpbo..',
      '..olbbbbbbbbbo..',
      '..obccccccccbo..',
      '..obccccccccbo..',
      '..obccccccccbo..',
      '.oobccccccccboo.',
      '..obccccccccso..',
      '..osbbbbbbbsso..',
      '...osssssssso...',
      '....oo....oo....',
      '................',
      '................',
    ],
    ghost: [
      '................',
      '................',
      '................',
      '....oooooooo....',
      '...ollwllllbo...',
      '..olbbbbbbbbbo..',
      '..obccccccccbo..',
      '..obccccccccbo..',
      '.oobccccccccboo.',
      '..obccccccccbo..',
      '..obccccccccso..',
      '..obbbbbbbbsso..',
      '..obbsbbbbssbo..',
      '..oo.oo..oo.oo..',
      '................',
      '................',
    ],
    owl: [
      '................',
      '................',
      '..oo........oo..',
      '...oloooooobo...',
      '..olllllllllbo..',
      '..olbbccccbbbo..',
      '..obccccccccbo..',
      '..obccccccccbo..',
      '..obccccccccbo..',
      '..obcccaacccbo..',
      '..obccccccccso..',
      '..osbbccccbsso..',
      '...osssssssso...',
      '....oa....ao....',
      '....oo....oo....',
      '................',
    ],
    cube: [
      '................',
      '................',
      '................',
      '..oooooooooooo..',
      '..olllllllllbo..',
      '..olbbbbbbbbbo..',
      '..obffffffffbo..',
      '..obffffffffbo..',
      '..obffffffffbo..',
      '..obffffffffbo..',
      '..obddddddddso..',
      '..osbbbbbbbsso..',
      '..osssssssssso..',
      '....oo....oo....',
      '................',
      '................',
    ],
  };

  // ── 8 Cute 8-Bit Expressions (drawn over the face zone x=4..11, y=6..10) ──
  // Format: array of [x, y, code] pixels so they stay ultra-compact and transparent around features.
  const FACE_PIXELS = {
    happy: [
      // Left eye (glossy 2x2) + right eye (glossy 2x2)
      [5, 7, 'w'], [6, 7, 'e'], [5, 8, 'e'], [6, 8, 'e'],
      [9, 7, 'w'], [10, 7, 'e'], [9, 8, 'e'], [10, 8, 'e'],
      // Rosy pixel blush cheeks + cute little smile
      [4, 9, 'p'], [11, 9, 'p'],
      [7, 9, 'm'], [8, 9, 'm'],
    ],
    focused: [
      [5, 7, 'e'], [6, 7, 'e'], [6, 8, 'w'], [5, 8, 'e'],
      [9, 7, 'e'], [10, 7, 'e'], [9, 8, 'w'], [10, 8, 'e'],
      [4, 9, 'p'], [11, 9, 'p'],
      [7, 10, 'm'], [8, 10, 'm'],
    ],
    curious: [
      [5, 7, 'w'], [6, 7, 'e'], [5, 8, 'e'], [6, 8, 'e'],
      [9, 6, 'e'], [10, 6, 'e'], [9, 7, 'w'], [10, 7, 'e'],
      [4, 9, 'p'], [11, 9, 'p'],
      [7, 9, 'm'], [8, 9, 'm'], [7, 10, 'm'],
    ],
    cool: [
      // Cute 8-bit pixel sunglasses with diagonal shine
      [4, 7, 'k'], [5, 7, 'w'], [6, 7, 'k'], [7, 7, 'k'], [8, 7, 'k'], [9, 7, 'w'], [10, 7, 'k'], [11, 7, 'k'],
      [5, 8, 'k'], [6, 8, 'k'], [9, 8, 'k'], [10, 8, 'k'],
      [4, 9, 'p'], [11, 9, 'p'],
      [7, 9, 'm'], [8, 9, 'm'], [9, 9, 'm'],
    ],
    wink: [
      [5, 7, 'w'], [6, 7, 'e'], [5, 8, 'e'], [6, 8, 'e'],
      [9, 7, 'e'], [10, 8, 'e'], [9, 8, 'e'],
      [4, 9, 'p'], [11, 9, 'p'],
      [7, 9, 'm'], [8, 9, 'm'],
    ],
    sleepy: [
      [5, 8, 'e'], [6, 8, 'e'],
      [9, 8, 'e'], [10, 8, 'e'],
      [4, 9, 'p'], [11, 9, 'p'],
      [7, 9, 'm'], [8, 9, 'm'],
    ],
    alert: [
      [5, 7, 'w'], [6, 7, 'e'], [5, 8, 'e'], [6, 8, 'w'],
      [9, 7, 'w'], [10, 7, 'e'], [9, 8, 'e'], [10, 8, 'w'],
      [4, 9, 'p'], [11, 9, 'p'],
      [7, 9, 'm'], [8, 9, 'm'],
    ],
    terminal: [
      // Crisp 8-bit >_ prompt face + cute rosy cheeks
      [5, 7, 'e'], [6, 8, 'e'], [5, 9, 'e'],
      [8, 9, 'e'], [9, 9, 'e'], [10, 9, 'e'],
      [4, 9, 'p'], [11, 9, 'p'],
    ],
  };

  // Cute 5-second blink/joy frame: happy ^ ^ squinting eyes + extra-warm blush!
  const BLINK_PIXELS = [
    [5, 8, 'e'], [6, 7, 'e'],
    [9, 7, 'e'], [10, 8, 'e'],
    [4, 9, 'p'], [5, 9, 'p'], [10, 9, 'p'], [11, 9, 'p'],
    [7, 9, 'm'], [8, 9, 'm'],
  ];

  // Terminal prompt blink frame: cursor _ flashes bright white!
  const TERMINAL_BLINK_PIXELS = [
    [5, 7, 'e'], [6, 8, 'e'], [5, 9, 'e'],
    [8, 9, 'w'], [9, 9, 'w'], [10, 9, 'w'],
    [4, 9, 'p'], [11, 9, 'p'],
  ];

  // ── 9 Cute Painted 8-Bit Accessories ──
  const ACCESSORY_PIXELS = {
    none: [],
    antenna: [
      [7, 2, 'o'], [8, 2, 'o'],
      [7, 1, 'a'], [8, 1, 'w'],
      [7, 0, 'a'],
    ],
    halo: [
      [5, 1, 'a'], [6, 1, 'a'], [7, 1, 'w'], [8, 1, 'w'], [9, 1, 'a'], [10, 1, 'a'],
      [4, 2, 'a'], [11, 2, 'a'],
    ],
    glasses: [
      [4, 6, 'k'], [5, 6, 'k'], [6, 6, 'k'], [9, 6, 'k'], [10, 6, 'k'], [11, 6, 'k'],
      [4, 7, 'k'], [7, 7, 'k'], [8, 7, 'k'], [11, 7, 'k'],
      [4, 8, 'k'], [7, 8, 'k'], [8, 8, 'k'], [11, 8, 'k'],
      [5, 9, 'k'], [6, 9, 'k'], [9, 9, 'k'], [10, 9, 'k'],
    ],
    headphones: [
      [4, 2, 'o'], [5, 2, 'l'], [6, 2, 'b'], [7, 2, 'b'], [8, 2, 'b'], [9, 2, 'b'], [10, 2, 'b'], [11, 2, 'o'],
      [3, 3, 'o'], [12, 3, 'o'],
      [2, 4, 'o'], [13, 4, 'o'],
      [1, 6, 'o'], [1, 7, 'l'], [1, 8, 'b'], [1, 9, 'o'],
      [14, 6, 'o'], [14, 7, 'l'], [14, 8, 'b'], [14, 9, 'o'],
    ],
    crown: [
      [5, 1, 'a'], [7, 0, 'a'], [8, 0, 'w'], [10, 1, 'a'],
      [5, 2, 'a'], [6, 2, 'a'], [7, 2, 'r'], [8, 2, 'a'], [9, 2, 'a'], [10, 2, 'a'],
      [5, 3, 'o'], [6, 3, 'a'], [7, 3, 'a'], [8, 3, 'a'], [9, 3, 'a'], [10, 3, 'o'],
    ],
    sprout: [
      [7, 2, 'g'], [8, 2, 'g'],
      [5, 1, 'g'], [6, 1, 'g'], [9, 1, 'g'], [10, 1, 'g'],
      [6, 0, 'w'], [9, 0, 'g'],
    ],
    bolt: [
      [12, 0, 'w'], [13, 0, 'a'],
      [11, 1, 'a'], [12, 1, 'a'],
      [12, 2, 'a'], [13, 2, 'a'],
      [11, 3, 'a'],
    ],
    beanie: [
      [7, 0, 'w'], [8, 0, 'w'],
      [5, 1, 'l'], [6, 1, 'l'], [7, 1, 'b'], [8, 1, 'b'], [9, 1, 'b'], [10, 1, 's'],
      [4, 2, 'l'], [5, 2, 'b'], [6, 2, 'b'], [7, 2, 'b'], [8, 2, 'b'], [9, 2, 'b'], [10, 2, 's'], [11, 2, 's'],
      [4, 3, 'w'], [5, 3, 'b'], [6, 3, 'w'], [7, 3, 'b'], [8, 3, 'w'], [9, 3, 'b'], [10, 3, 'w'], [11, 3, 's'],
    ],
  };

  // Tiny 8-bit sparkle that twinkles during the 5-second cute animation beat
  const SPARKLE_PIXELS = [
    [14, 0, 'a'],
    [13, 1, 'a'], [14, 1, 'w'], [15, 1, 'a'],
    [14, 2, 'a'],
  ];

  // Compiles a 16×16 ASCII sprite map into run-length merged crisp <rect> elements.
  function compileMap(rows) {
    let out = '';
    for (let y = 0; y < rows.length; y++) {
      const row = rows[y];
      let x = 0;
      while (x < row.length) {
        const ch = row[x];
        if (ch === '.' || !PIXEL_CLASS[ch]) { x++; continue; }
        let run = 1;
        while (x + run < row.length && row[x + run] === ch) run++;
        out += `<rect class="${PIXEL_CLASS[ch]}" x="${x}" y="${y}" width="${run}" height="1"/>`;
        x += run;
      }
    }
    return out;
  }

  function compilePixels(list, skipOwlMouth) {
    let out = '';
    for (let i = 0; i < list.length; i++) {
      const [x, y, ch] = list[i];
      if (skipOwlMouth && ch === 'm' && y === 9) continue; // keep the owl's painted golden beak clear
      const cls = PIXEL_CLASS[ch];
      if (!cls) continue;
      out += `<rect class="${cls}" x="${x}" y="${y}" width="1" height="1"/>`;
    }
    return out;
  }

  // Deterministic phase stagger (0s..4.5s) so a roster of bots doesn't blink in lockstep.
  function animDelay(av) {
    const key = `${av.shape || 'crt'}:${av.face || 'happy'}:${av.color || 'cyan'}:${av.accessory || 'none'}`;
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
    return -((h % 45) / 10).toFixed(1) + 's';
  }

  function escAttr(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // Pre-compile static sprite layers for instant rendering
  const COMPILED_SHAPES = Object.fromEntries(Object.entries(SHAPE_MAPS).map(([k, rows]) => [k, compileMap(rows)]));
  const COMPILED_ACC = Object.fromEntries(Object.entries(ACCESSORY_PIXELS).map(([k, px]) => [k, compilePixels(px, false)]));
  const COMPILED_SPARKLE = compilePixels(SPARKLE_PIXELS, false);

  /**
   * Renders a cute 8-bit painted TerminalVibe Bot character avatar HTML string.
   * @param {object} avatar - { shape, face, accessory, color, customImage? }
   * @param {object} opts   - { size?: number, working?: boolean, className?: string, label?: string, static?: boolean }
   */
  function renderAvatar(avatar, opts = {}) {
    const av = avatar || {};
    const size = Number(opts.size) || 32;
    const shape = SHAPE_MAPS[av.shape] ? av.shape : 'crt';
    const face = FACE_PIXELS[av.face] ? av.face : 'happy';
    const accessory = ACCESSORY_PIXELS[av.accessory] ? av.accessory : 'none';
    const colorCss = COLOR_MAP[av.color] || COLOR_MAP.cyan;
    const isScreen = SCREEN_SHAPES.has(shape);
    const cls = [
      'bot-av',
      'bot-av-8bit',
      isScreen ? 'bot-av-screen' : 'bot-av-cream',
      opts.working ? 'working' : '',
      opts.static ? 'bot-av-static' : '',
      opts.className || '',
    ].filter(Boolean).join(' ');
    const aria = opts.label ? ` role="img" aria-label="${escAttr(opts.label)}"` : ' aria-hidden="true"';
    const delay = opts.static ? '0s' : animDelay(av);

    if (av.customImage && /^data:image\//i.test(av.customImage)) {
      return `<span class="${cls} bot-av-img" style="--bot-c:${colorCss};--bot-delay:${delay};width:${size}px;height:${size}px"${aria}>`
        + `<img src="${escAttr(av.customImage)}" alt="" draggable="false"></span>`;
    }

    const skipOwlMouth = shape === 'owl';
    const idleFace = compilePixels(FACE_PIXELS[face], skipOwlMouth);
    const blinkFace = compilePixels(face === 'terminal' ? TERMINAL_BLINK_PIXELS : BLINK_PIXELS, skipOwlMouth);
    const accSvg = COMPILED_ACC[accessory] || '';

    const svg = `<svg viewBox="0 0 16 16" width="${size}" height="${size}" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg">`
      + `<g class="ba-anim-body">`
      + COMPILED_SHAPES[shape]
      + `<g class="ba-face-idle">${idleFace}</g>`
      + `<g class="ba-face-blink">${blinkFace}</g>`
      + `</g>`
      + (accSvg ? `<g class="ba-anim-acc">${accSvg}</g>` : '')
      + `<g class="ba-anim-spark">${COMPILED_SPARKLE}</g>`
      + `</svg>`;

    return `<span class="${cls}" style="--bot-c:${colorCss};--bot-delay:${delay};width:${size}px;height:${size}px"${aria}>${svg}</span>`;
  }

  function randomAvatar() {
    const pick = arr => arr[Math.floor(Math.random() * arr.length)].id;
    return {
      shape: pick(SHAPES),
      face: pick(FACES),
      accessory: pick(ACCESSORIES),
      color: pick(COLORS),
    };
  }

  window.TerminalVibeBots = {
    SHAPES,
    FACES,
    ACCESSORIES,
    COLORS,
    PRESETS,
    renderAvatar,
    randomAvatar,
  };
})();
