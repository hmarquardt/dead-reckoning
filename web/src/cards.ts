/**
 * Social-card design system, ported from `ops/generate_social_cards.py`.
 *
 * The Python generator renders cards with a headless browser, which cannot run inside a
 * Cloudflare Worker. This module reproduces the same visual identity as SVG (pure, no
 * I/O, fully testable) and `raster.ts` turns it into the 1200x630 PNG that Open Graph
 * crawlers require. Both paths must stay visually identical: change one, change both.
 */

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

/** Palette: the observatory's dark tile and teal accents. */
const INK = "#0b1220";
const INK_SOFT = "#121c2f";
const TEAL = "#2dd4bf";
const TEAL_LIGHT = "#5eead4";
const TEAL_PALE = "#9fe9dd";
const TEAL_MUTED = "#7fe3d3";
const RULE = "rgba(94,234,212,0.18)";
const FRAME = "rgba(94,234,212,0.22)";
const RING = "#134e4a";
const TEXT = "#e8eef7";
const TEXT_SUB = "#c6d4e6";
const TEXT_FOOT = "#7d8ea6";
const TEXT_FOOT_STRONG = "#b9cbdf";

export interface CardSpec {
  /** Small pill above the headline, e.g. "PROJECT CHARTER". */
  kicker: string;
  /** Headline; wrapped automatically. */
  title: string;
  /** One or two supporting lines. */
  subtitle: string;
  /** Accent line under the subtitle. */
  note: string;
  footerLeft?: string;
  footerRight?: string;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Greedy word wrap. SVG renderers do not wrap text, and a card must never overflow into
 * the footer band, so widths are measured here. 0.54em is a conservative average advance
 * for Inter at these sizes.
 */
export function wrapText(text: string, fontSize: number, maxWidth: number): string[] {
  const maxChars = Math.max(8, Math.floor(maxWidth / (fontSize * 0.54)));
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (word.length > maxChars) {
      if (line) lines.push(line);
      for (let i = 0; i < word.length; i += maxChars) lines.push(word.slice(i, i + maxChars));
      line = "";
      continue;
    }
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length <= maxChars) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Type scale that keeps any headline inside the safe area above the footer rule. */
function typeScale(title: string, subtitle: string): { title: number; sub: number } {
  const titleSize = title.length <= 24 ? 78 : title.length <= 40 ? 66 : 56;
  const subSize = subtitle.length <= 58 ? 31 : subtitle.length <= 78 ? 27 : 24;
  return { title: titleSize, sub: subSize };
}

function radar(): string {
  const cx = 985;
  const cy = 318;
  const rings = [
    [250, 0.85],
    [185, 0.7],
    [120, 0.55],
    [55, 0.45],
  ]
    .map(
      ([r, o]) =>
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${RING}" stroke-width="2" opacity="${o}"/>`,
    )
    .join("");
  const spokes = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ]
    .map(
      ([dx, dy]) =>
        `<line x1="${cx}" y1="${cy}" x2="${cx + 250 * dx}" y2="${cy + 250 * dy}" stroke="${RING}" stroke-width="2" opacity="0.5"/>`,
    )
    .join("");
  return `<g>${rings}${spokes}<path d="M985 318 L985 68 A250 250 0 0 1 1202 193 Z" fill="url(#sweep)" opacity="0.55"/><circle cx="985" cy="318" r="7" fill="${TEAL_LIGHT}"/></g>`;
}

interface TextOpts {
  x: number;
  y: number;
  size: number;
  weight: number;
  fill: string;
  lineHeight: number;
  letterSpacing?: number;
}

function textLines(lines: string[], o: TextOpts): string {
  const tspans = lines
    .map(
      (line, i) =>
        `<tspan x="${o.x}" dy="${i === 0 ? 0 : o.size * o.lineHeight}">${escapeXml(line)}</tspan>`,
    )
    .join("");
  const spacing = o.letterSpacing ? ` letter-spacing="${o.letterSpacing}"` : "";
  return `<text x="${o.x}" y="${o.y}" font-family="Inter" font-size="${o.size}" font-weight="${o.weight}" fill="${o.fill}"${spacing}>${tspans}</text>`;
}

export interface CardLayout {
  titleLines: string[];
  subLines: string[];
  noteLines: string[];
  titleSize: number;
  subSize: number;
  titleY: number;
  subY: number;
  noteY: number;
  /** Baseline of the last rendered line; must stay above the footer rule (522). */
  bottom: number;
}

const CONTENT_TOP = 220;
const CONTENT_BOTTOM = 496;

/**
 * Lay the card out, shrinking type until every line fits above the footer rule. Without
 * this, a long published headline could overlap the branding band, so the fit is a hard
 * constraint rather than an aesthetic preference.
 */
export function layoutCard(spec: CardSpec): CardLayout {
  const base = typeScale(spec.title, spec.subtitle);
  for (const scale of [1, 0.94, 0.88, 0.82, 0.76, 0.7]) {
    const titleSize = Math.round(base.title * scale);
    const subSize = Math.round(base.sub * scale);
    const titleLines = wrapText(spec.title, titleSize, 790);
    const subLines = wrapText(spec.subtitle, subSize, 790);
    const noteLines = wrapText(spec.note, 22, 790).slice(0, 2);
    const titleY = CONTENT_TOP + titleSize * 0.78;
    const titleBottom = titleY + (titleLines.length - 1) * titleSize * 1.12 + titleSize * 0.26;
    const subY = titleBottom + 34 + subSize * 0.78;
    const subBottom = subY + (subLines.length - 1) * subSize * 1.32 + subSize * 0.26;
    const noteY = subBottom + 38 + 22 * 0.78;
    const bottom = noteY + (noteLines.length - 1) * 22 * 1.32;
    if (bottom <= CONTENT_BOTTOM) {
      return { titleLines, subLines, noteLines, titleSize, subSize, titleY, subY, noteY, bottom };
    }
  }
  // Even the smallest normal scale did not fit (e.g. a 200-character unbroken token).
  // Truncate progressively rather than emit a card that overflows its own footer band.
  for (const titleSize of [40, 36, 32, 28]) {
    const subSize = Math.max(20, Math.round(titleSize * 0.55));
    const titleLines = wrapText(spec.title.slice(0, 140), titleSize, 790).slice(0, 4);
    const subLines = wrapText(spec.subtitle.slice(0, 160), subSize, 790).slice(0, 2);
    const titleY = CONTENT_TOP + titleSize * 0.78;
    const titleBottom = titleY + (titleLines.length - 1) * titleSize * 1.12 + titleSize * 0.26;
    const subY = titleBottom + 30 + subSize * 0.78;
    const bottom = subY + (subLines.length - 1) * subSize * 1.32;
    if (bottom <= CONTENT_BOTTOM) {
      return { titleLines, subLines, noteLines: [], titleSize, subSize, titleY, subY, noteY: subY, bottom };
    }
  }
  // Final guard: one clipped line each. This cannot overflow, by construction.
  return {
    titleLines: [spec.title.slice(0, 40)],
    subLines: [spec.subtitle.slice(0, 60)],
    noteLines: [],
    titleSize: 28,
    subSize: 20,
    titleY: CONTENT_TOP + 22,
    subY: CONTENT_TOP + 62,
    noteY: CONTENT_TOP + 62,
    bottom: CONTENT_TOP + 62,
  };
}

/** Render one card to a complete SVG document. */
export function cardSvg(spec: CardSpec): string {
  const l = layoutCard(spec);
  const kicker = fitKicker(spec.kicker);
  const footerLeft = escapeXml(spec.footerLeft ?? "Elastic Banana Research · deadreckoning.elasticbanana.com");
  const footerRight = escapeXml(spec.footerRight ?? "Long Tail Hackathon · CoinGecko × Superteam");
  const titleBlock = textLines(l.titleLines, {
    x: 74,
    y: l.titleY,
    size: l.titleSize,
    weight: 800,
    fill: TEXT,
    lineHeight: 1.12,
  });
  const subBlock = textLines(l.subLines, {
    x: 74,
    y: l.subY,
    size: l.subSize,
    weight: 500,
    fill: TEXT_SUB,
    lineHeight: 1.32,
  });
  const noteBlock = l.noteLines.length
    ? textLines(l.noteLines, { x: 74, y: l.noteY, size: 22, weight: 400, fill: TEAL_MUTED, lineHeight: 1.32 })
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">
<defs>
<radialGradient id="glow" cx="0.88" cy="0.46" r="0.62">
<stop offset="0%" stop-color="${TEAL}" stop-opacity="0.16"/>
<stop offset="55%" stop-color="${TEAL}" stop-opacity="0.03"/>
<stop offset="100%" stop-color="${INK}" stop-opacity="0"/>
</radialGradient>
<radialGradient id="sweep" cx="0.5" cy="0.5" r="0.5">
<stop offset="0%" stop-color="${TEAL}" stop-opacity="0.55"/>
<stop offset="100%" stop-color="${TEAL}" stop-opacity="0"/>
</radialGradient>
</defs>
<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${INK}"/>
<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="url(#glow)"/>
${radar()}
<rect x="26" y="26" width="${CARD_WIDTH - 52}" height="${CARD_HEIGHT - 52}" rx="18" fill="none" stroke="${FRAME}" stroke-width="1"/>
<rect x="74" y="98" width="12" height="12" rx="3" fill="${TEAL}"/>
<text x="100" y="110" font-family="Inter" font-size="21" font-weight="700" fill="${TEAL_PALE}" letter-spacing="7">DEAD RECKONING</text>
<rect x="74" y="140" width="${kicker.width}" height="46" rx="23" fill="${INK_SOFT}" stroke="rgba(94,234,212,0.45)" stroke-width="1"/>
<text x="95" y="${140 + 30}" font-family="Inter" font-size="${kicker.size}" font-weight="700" fill="${TEAL_LIGHT}" letter-spacing="${kicker.tracking}">${escapeXml(spec.kicker)}</text>
${titleBlock}
${subBlock}
${noteBlock}
<rect x="74" y="522" width="${CARD_WIDTH - 148}" height="1" fill="${RULE}"/>
<text x="74" y="570" font-family="Inter" font-size="17" font-weight="600" fill="${TEXT_FOOT_STRONG}" letter-spacing="0.6">${footerLeft}</text>
<text x="${CARD_WIDTH - 74}" y="570" font-family="Inter" font-size="17" font-weight="400" fill="${TEXT_FOOT}" letter-spacing="0.6" text-anchor="end">${footerRight}</text>
</svg>`;
}

interface KickerFit {
  width: number;
  size: number;
  tracking: number;
}

/**
 * Fit the kicker pill: tracking tightens first (cheap, keeps the type size), then the font
 * shrinks. Capped at 640px so a long label cannot run under the radar rings.
 */
export function fitKicker(text: string, maxWidth = 640): KickerFit {
  const chars = Math.max(1, text.length);
  for (const size of [19, 18, 17, 16]) {
    for (const tracking of [4.9, 3.6, 2.6, 1.8, 1.2, 0.6, 0.2]) {
      const width = Math.round(chars * (size * 0.58 + tracking) + 44);
      if (width <= maxWidth) return { width, size, tracking };
    }
  }
  return { width: maxWidth, size: 15, tracking: 0.1 };
}
