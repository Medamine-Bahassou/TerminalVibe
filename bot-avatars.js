/* TerminalVibe Signature Bot Character Avatar System
 *
 * Modular geometric companion characters designed specifically for TerminalVibe's
 * calm, precision dark/light design system:
 *  - 8 distinct character silhouettes (crt, visor, capsule, hex, cat, ghost, owl, cube)
 *  - 8 expressive faces (happy, focused, curious, cool, wink, sleepy, alert, terminal)
 *  - 9 accessories (none, antenna, halo, glasses, headphones, crown, sprout, bolt, beanie)
 *  - 8 theme-aware color palettes (derived from CSS ANSI / accent tokens)
 *  - Supports custom uploaded images seamlessly in the same frame
 *
 * Exposed as window.TerminalVibeBots (vanilla IIFE, zero dependencies).
 */
(function () {
  'use strict';

  const SHAPES = [
    { id: 'crt', label: 'Terminal' },
    { id: 'visor', label: 'Visor' },
    { id: 'capsule', label: 'Orbital' },
    { id: 'hex', label: 'Sentinel' },
    { id: 'cat', label: 'Bit Cat' },
    { id: 'ghost', label: 'Daemon' },
    { id: 'owl', label: 'Owl' },
    { id: 'cube', label: 'Voxel' },
  ];

  const FACES = [
    { id: 'happy', label: 'Friendly' },
    { id: 'focused', label: 'Focused' },
    { id: 'curious', label: 'Curious' },
    { id: 'cool', label: 'Sharp' },
    { id: 'wink', label: 'Wink' },
    { id: 'sleepy', label: 'Calm' },
    { id: 'alert', label: 'Alert' },
    { id: 'terminal', label: 'Prompt >_' },
  ];

  const ACCESSORIES = [
    { id: 'none', label: 'None' },
    { id: 'antenna', label: 'Antenna' },
    { id: 'halo', label: 'Orbital ring' },
    { id: 'glasses', label: 'Frames' },
    { id: 'headphones', label: 'Headset' },
    { id: 'crown', label: 'Crown' },
    { id: 'sprout', label: 'Sprout' },
    { id: 'bolt', label: 'Spark' },
    { id: 'beanie', label: 'Cap' },
  ];

  const COLORS = [
    { id: 'cyan', label: 'Cyan', css: 'var(--ansi-cyan, #7dcfff)' },
    { id: 'blue', label: 'Blue', css: 'var(--ansi-blue, #7aa2f7)' },
    { id: 'violet', label: 'Violet', css: 'var(--ansi-magenta, #bb9af7)' },
    { id: 'emerald', label: 'Emerald', css: 'var(--ansi-green, #9ece6a)' },
    { id: 'amber', label: 'Amber', css: 'var(--ansi-yellow, #e0af68)' },
    { id: 'coral', label: 'Coral', css: 'var(--ansi-red, #f7768e)' },
    { id: 'accent', label: 'Accent', css: 'var(--accent, #89b4fa)' },
    { id: 'mono', label: 'Mono', css: 'var(--fg, #cdd6f4)' },
  ];

  const PRESETS = [
    { name: 'Sentinel', avatar: { shape: 'hex', face: 'focused', accessory: 'glasses', color: 'cyan' } },
    { name: 'Scout', avatar: { shape: 'owl', face: 'curious', accessory: 'antenna', color: 'amber' } },
    { name: 'Pulse', avatar: { shape: 'crt', face: 'terminal', accessory: 'bolt', color: 'emerald' } },
    { name: 'Architect', avatar: { shape: 'visor', face: 'cool', accessory: 'halo', color: 'violet' } },
    { name: 'Scribe', avatar: { shape: 'cat', face: 'happy', accessory: 'headphones', color: 'coral' } },
    { name: 'Daemon', avatar: { shape: 'ghost', face: 'wink', accessory: 'none', color: 'blue' } },
    { name: 'Voxel', avatar: { shape: 'cube', face: 'alert', accessory: 'sprout', color: 'accent' } },
    { name: 'Orbit', avatar: { shape: 'capsule', face: 'sleepy', accessory: 'crown', color: 'mono' } },
  ];

  const COLOR_MAP = Object.fromEntries(COLORS.map(c => [c.id, c.css]));

  function shapeSvg(shape) {
    // Shared CSS classes styled cleanly in workspace.css:
    //  .ba-body    -> subtle tinted character shell + crisp --bot-c stroke
    //  .ba-screen  -> deep recessed faceplate
    //  .ba-trim    -> subtle secondary geometric details
    //  .ba-hi      -> top specular sheen
    switch (shape) {
      case 'visor':
        return `
          <rect class="ba-trim" x="6" y="29" width="5" height="11" rx="2.5"/>
          <rect class="ba-trim" x="53" y="29" width="5" height="11" rx="2.5"/>
          <path class="ba-body" d="M12 31 C12 18 20 13 32 13 C44 13 52 18 52 31 L52 44 C52 50 47 54 41 54 L23 54 C17 54 12 50 12 44 Z"/>
          <path class="ba-hi" d="M19 18 C24 16 40 16 45 18" fill="none"/>
          <rect class="ba-screen" x="15" y="24" width="34" height="19" rx="9.5"/>`;
      case 'capsule':
        return `
          <circle class="ba-trim" cx="9.5" cy="35" r="3"/>
          <circle class="ba-trim" cx="54.5" cy="35" r="3"/>
          <rect class="ba-body" x="13" y="13" width="38" height="42" rx="19"/>
          <path class="ba-hi" d="M23 17.5 C28 16 36 16 41 17.5" fill="none"/>
          <rect class="ba-screen" x="18" y="23" width="28" height="21" rx="10"/>`;
      case 'hex':
        return `
          <path class="ba-trim" d="M7 30 L12 27 L12 42 L7 39 Z"/>
          <path class="ba-trim" d="M57 30 L52 27 L52 42 L57 39 Z"/>
          <path class="ba-body" d="M22 14 L42 14 L52 24 L52 44 L42 54 L22 54 L12 44 L12 24 Z"/>
          <path class="ba-hi" d="M23 17.5 L41 17.5" fill="none"/>
          <path class="ba-screen" d="M23 23 L41 23 L46 28 L46 41 L41 46 L23 46 L18 41 L18 28 Z"/>`;
      case 'cat':
        return `
          <path class="ba-body" d="M13 26 L15 12 L25 19 L39 19 L49 12 L51 26 L51 43 C51 50 45 54 38 54 L26 54 C19 54 13 50 13 43 Z"/>
          <path class="ba-trim" d="M16.5 22 L17.5 15.5 L22.5 19.5 Z"/>
          <path class="ba-trim" d="M47.5 22 L46.5 15.5 L41.5 19.5 Z"/>
          <rect class="ba-screen" x="17" y="24" width="30" height="21" rx="8"/>
          <path class="ba-whisker" d="M8 34 L13 35 M8 39 L13 38.5 M56 34 L51 35 M56 39 L51 38.5"/>`;
      case 'ghost':
        return `
          <path class="ba-body" d="M13 32 C13 19 21 13 32 13 C43 13 51 19 51 32 L51 52 C48 54 45 50 42 50 C39 50 37 54 32 54 C27 54 25 50 22 50 C19 50 16 54 13 52 Z"/>
          <path class="ba-hi" d="M21 18 C26 16 38 16 43 18" fill="none"/>
          <rect class="ba-screen" x="18" y="23" width="28" height="20" rx="9"/>`;
      case 'owl':
        return `
          <path class="ba-body" d="M12 20 L21 15 L32 17 L43 15 L52 20 L49 27 C51 31 51 41 48 47 C45 52 39 54 32 54 C25 54 19 52 16 47 C13 41 13 31 15 27 Z"/>
          <rect class="ba-screen" x="17" y="24" width="30" height="20" rx="9"/>
          <path class="ba-trim" d="M29.5 46 L32 49 L34.5 46 Z"/>`;
      case 'cube':
        return `
          <rect class="ba-trim" x="26" y="10" width="12" height="4" rx="2"/>
          <rect class="ba-body" x="12" y="14" width="40" height="40" rx="9"/>
          <path class="ba-hi" d="M19 18 L45 18" fill="none"/>
          <rect class="ba-screen" x="17" y="22" width="30" height="23" rx="5"/>
          <rect class="ba-trim" x="27" y="48.5" width="10" height="2" rx="1"/>`;
      case 'crt':
      default:
        return `
          <rect class="ba-trim" x="20" y="52" width="7" height="3.5" rx="1.75"/>
          <rect class="ba-trim" x="37" y="52" width="7" height="3.5" rx="1.75"/>
          <rect class="ba-body" x="10" y="15" width="44" height="38" rx="10"/>
          <path class="ba-hi" d="M18 19 L46 19" fill="none"/>
          <rect class="ba-screen" x="15" y="22" width="34" height="23" rx="6"/>
          <circle class="ba-led" cx="45" cy="48.5" r="1.4"/>`;
    }
  }

  function faceSvg(face) {
    switch (face) {
      case 'focused':
        return `
          <path class="ba-eye-stroke" d="M22 30.5 L28.5 32.5 M42 30.5 L35.5 32.5"/>
          <rect class="ba-eye" x="22.5" y="33" width="5.5" height="2.6" rx="1.3"/>
          <rect class="ba-eye" x="36" y="33" width="5.5" height="2.6" rx="1.3"/>
          <path class="ba-mouth" d="M28.5 39.5 L35.5 39.5"/>`;
      case 'curious':
        return `
          <circle class="ba-eye" cx="25.5" cy="32.5" r="3.1"/>
          <circle class="ba-glint" cx="24.5" cy="31.5" r="1"/>
          <circle class="ba-eye" cx="38.5" cy="31" r="2.3"/>
          <circle class="ba-mouth-o" cx="32.5" cy="39.5" r="2"/>`;
      case 'cool':
        return `
          <path class="ba-eye" d="M21 30.5 L29.5 30.5 L28 35.5 L22.5 35.5 Z"/>
          <path class="ba-eye" d="M34.5 30.5 L43 30.5 L41.5 35.5 L36 35.5 Z"/>
          <path class="ba-eye-stroke" d="M29.5 32 L34.5 32"/>
          <path class="ba-mouth" d="M28.5 39.5 Q33 41 36.5 38.5"/>`;
      case 'wink':
        return `
          <circle class="ba-eye" cx="25.5" cy="32.5" r="2.7"/>
          <circle class="ba-glint" cx="24.7" cy="31.7" r="0.9"/>
          <path class="ba-eye-stroke" d="M36 31 L40.5 33 L36 35"/>
          <path class="ba-mouth" d="M27.5 38.5 Q32 42 36.5 38.5"/>`;
      case 'sleepy':
        return `
          <path class="ba-eye-stroke" d="M22 33 Q25.5 35.8 29 33"/>
          <path class="ba-eye-stroke" d="M35 33 Q38.5 35.8 42 33"/>
          <path class="ba-mouth" d="M29.5 39.5 Q32 40.5 34.5 39.5"/>`;
      case 'alert':
        return `
          <circle class="ba-eye-ring" cx="25.5" cy="32.5" r="3.2"/>
          <circle class="ba-eye" cx="25.5" cy="32.5" r="1.4"/>
          <circle class="ba-eye-ring" cx="38.5" cy="32.5" r="3.2"/>
          <circle class="ba-eye" cx="38.5" cy="32.5" r="1.4"/>
          <path class="ba-mouth" d="M29.5 39.8 L34.5 39.8"/>`;
      case 'terminal':
        return `
          <path class="ba-eye-stroke" d="M22.5 29.5 L28 33.5 L22.5 37.5"/>
          <path class="ba-eye-stroke" d="M31.5 37.5 L40.5 37.5"/>`;
      case 'happy':
      default:
        return `
          <circle class="ba-eye" cx="25.5" cy="32.5" r="2.7"/>
          <circle class="ba-glint" cx="24.7" cy="31.7" r="0.9"/>
          <circle class="ba-eye" cx="38.5" cy="32.5" r="2.7"/>
          <circle class="ba-glint" cx="37.7" cy="31.7" r="0.9"/>
          <path class="ba-mouth" d="M27.5 38.5 Q32 42 36.5 38.5"/>`;
    }
  }

  function accessorySvg(accessory) {
    switch (accessory) {
      case 'antenna':
        return `
          <path class="ba-acc-stroke" d="M32 14 L32 7"/>
          <circle class="ba-acc-fill" cx="32" cy="5.5" r="2.4"/>`;
      case 'halo':
        return `
          <ellipse class="ba-acc-stroke" cx="32" cy="7.5" rx="11.5" ry="3"/>`;
      case 'glasses':
        return `
          <circle class="ba-acc-frame" cx="25.5" cy="32.5" r="5"/>
          <circle class="ba-acc-frame" cx="38.5" cy="32.5" r="5"/>
          <path class="ba-acc-frame" d="M30.5 32.5 L33.5 32.5"/>`;
      case 'headphones':
        return `
          <path class="ba-acc-stroke" d="M11 31 C11 14 20 8 32 8 C44 8 53 14 53 31"/>
          <rect class="ba-acc-fill" x="6.5" y="28" width="5" height="12" rx="2.5"/>
          <rect class="ba-acc-fill" x="52.5" y="28" width="5" height="12" rx="2.5"/>`;
      case 'crown':
        return `
          <path class="ba-acc-fill" d="M22 14 L24 6.5 L29 10.5 L32 5 L35 10.5 L40 6.5 L42 14 Z"/>`;
      case 'sprout':
        return `
          <path class="ba-acc-stroke" d="M32 14 L32 8"/>
          <path class="ba-acc-fill" d="M32 9 C27 9 24.5 6.5 25.5 4 C29 4 31.5 6 32 9 Z"/>
          <path class="ba-acc-fill" d="M32 9 C37 9 39.5 6.5 38.5 4 C35 4 32.5 6 32 9 Z"/>`;
      case 'bolt':
        return `
          <path class="ba-acc-fill" d="M44 4.5 L39.5 11.5 L43 11.5 L40.5 17 L47 9.5 L43.5 9.5 Z"/>`;
      case 'beanie':
        return `
          <path class="ba-acc-fill" d="M18 16 C19 9 25 6.5 32 6.5 C39 6.5 45 9 46 16 Z"/>
          <rect class="ba-acc-fill" x="16.5" y="13.5" width="31" height="4" rx="2"/>
          <circle class="ba-acc-fill" cx="32" cy="5.5" r="2.2"/>`;
      case 'none':
      default:
        return '';
    }
  }

  function escAttr(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /**
   * Renders a TerminalVibe Bot character avatar HTML string.
   * @param {object} avatar - { shape, face, accessory, color, customImage? }
   * @param {object} opts   - { size?: number, working?: boolean, className?: string, label?: string }
   */
  function renderAvatar(avatar, opts = {}) {
    const av = avatar || {};
    const size = Number(opts.size) || 32;
    const colorCss = COLOR_MAP[av.color] || COLOR_MAP.cyan;
    const cls = ['bot-av', opts.working ? 'working' : '', opts.className || ''].filter(Boolean).join(' ');
    const aria = opts.label ? ` role="img" aria-label="${escAttr(opts.label)}"` : ' aria-hidden="true"';

    if (av.customImage && /^data:image\//i.test(av.customImage)) {
      return `<span class="${cls} bot-av-img" style="--bot-c:${colorCss};width:${size}px;height:${size}px"${aria}>`
        + `<img src="${escAttr(av.customImage)}" alt="" draggable="false"></span>`;
    }

    const svg = `<svg viewBox="0 0 64 64" width="${size}" height="${size}" fill="none" xmlns="http://www.w3.org/2000/svg">`
      + shapeSvg(av.shape || 'crt')
      + faceSvg(av.face || 'happy')
      + accessorySvg(av.accessory || 'none')
      + `</svg>`;

    return `<span class="${cls}" style="--bot-c:${colorCss};width:${size}px;height:${size}px"${aria}>${svg}</span>`;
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
