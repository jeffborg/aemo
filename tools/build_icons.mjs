// Draws the app icons and the iPhone and iPad launch screens, and lists the launch screens in web/index.html:
//
//     node tools/build_icons.mjs
//
// The icon is the NEM regions behind a bolt. The launch screen is the real network, from web/network.json.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { STATE_PATHS } from '../web/js/map.js';
import { STATES_TRANSFORM, linePaths, project } from '../web/js/network.js';

const WEB = new URL('../web/', import.meta.url);

// Width, height and pixels per point. An iPhone or iPad only shows a launch screen that fits it exactly.
const IPHONES = [[375, 667, 2], [414, 736, 3], [375, 812, 3], [414, 896, 2], [414, 896, 3], [390, 844, 3], [428, 926, 3], [393, 852, 3], [430, 932, 3], [402, 874, 3], [420, 912, 3], [440, 956, 3]];
const IPADS = [[744, 1133, 2], [768, 1024, 2], [810, 1080, 2], [820, 1180, 2], [834, 1112, 2], [834, 1194, 2], [834, 1210, 2], [1024, 1366, 2], [1032, 1376, 2]];

const states = Object.values(STATE_PATHS).map((d) => `<path d="${d}"/>`).join('');
const BOLT = 'M296 76 148 286h92l-28 150 152-214h-96z';

/** `size` is how much of the icon the map fills. Android may trim a maskable icon to its middle. */
const icon = (size = 1) => {
  const scale = 448 / 658; // the outlines are 427 by 658, from 3, 4
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><linearGradient id="amber" x2="1" y2="1"><stop stop-color="#ffd83d"/><stop offset="1" stop-color="#ff8a1f"/></linearGradient></defs><rect width="512" height="512" fill="url(#amber)"/><g transform="translate(256 256) scale(${size})"><g transform="scale(${scale.toFixed(4)}) translate(-216.5 -333)" fill="#0c1a33" stroke="#0c1a33" stroke-width="16" stroke-linejoin="round">${states}</g><path d="${BOLT}" transform="translate(6 6) scale(.8) translate(-256 -256)" fill="#fff"/></g></svg>`;
};

const network = JSON.parse(readFileSync(new URL('network.json', WEB)));
const small = linePaths(network.filter(([kv]) => kv < 220));
const big = linePaths(network.filter(([kv]) => kv >= 220));

function launchScreen(width, height) {
  const [left, right, top, bottom] = [project.x(129000), project.x(153700), project.y(-10600), project.y(-43700)];
  const scale = Math.min((width * 0.88) / (right - left), (height * 0.6) / (bottom - top));
  const mapHeight = (bottom - top) * scale;
  const text = Math.min(width, height) * 0.085;
  const start = (height - mapHeight - text * 2) / 2;
  const line = (d, stroke, thickness) => `<path d="${d}" stroke="${stroke}" stroke-width="${(thickness * mapHeight) / 690 / scale}"/>`;
  return `<style>*{margin:0}</style><svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="display:block">
    <defs><radialGradient id="night" gradientUnits="userSpaceOnUse" cx="${width / 2}" cy="${height * 0.45}" r="${height * 0.6}"><stop stop-color="#173a6b"/><stop offset="1" stop-color="#050b18"/></radialGradient>
    <filter id="glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${(9 * mapHeight) / 690 / scale}"/></filter></defs>
    <rect width="${width}" height="${height}" fill="url(#night)"/>
    <g transform="translate(${width / 2 - ((left + right) / 2) * scale} ${start - top * scale}) scale(${scale})">
      <g transform="${STATES_TRANSFORM}" fill="#12305a" stroke="#2c5a94" stroke-width="2">${states}</g>
      <g fill="none" stroke-linecap="round" stroke-linejoin="round"><g filter="url(#glow)" opacity=".9">${line(small, '#ff8a1f', 5)}${line(big, '#ff8a1f', 14)}</g>${line(small, '#ffb347', 1.8)}${line(big, '#ffd84a', 5)}</g>
    </g>
    <text x="${width / 2}" y="${start + mapHeight + text * 1.8}" text-anchor="middle" fill="#fff" font-family="Roboto, system-ui, sans-serif" font-weight="600" font-size="${text}">NEM Data</text></svg>`;
}

const browser = await chromium.launch();
async function draw(html, width, height, ratio, path) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: ratio });
  await page.setContent(html);
  // The glow is a tenth of the size as a JPEG
  await page.screenshot({ path: new URL(path, WEB).pathname, ...(path.endsWith('.jpg') && { type: 'jpeg', quality: 85 }) });
  await page.close();
}

writeFileSync(new URL('icon.svg', WEB), `${icon()}\n`);
const square = (svg) => `<style>*{margin:0}svg{display:block}</style>${svg}`;
for (const [size, path, fill] of [[180, 'apple-touch-icon.png'], [192, 'icon-192.png'], [512, 'icon-512.png'], [512, 'icon-maskable-512.png', 0.8]]) {
  await draw(square(icon(fill)), size, size, 1, path);
}

mkdirSync(new URL('launch/', WEB), { recursive: true });
const links = [];
const screens = [...IPHONES.map((size) => [...size, 'portrait']), ...IPADS.flatMap((size) => [[...size, 'portrait'], [...size, 'landscape']])];
for (const [width, height, ratio, way] of screens) {
  const [across, down] = way === 'portrait' ? [width, height] : [height, width];
  const path = `launch/${across * ratio}x${down * ratio}.jpg`;
  await draw(launchScreen(across, down), across, down, ratio, path);
  // The device's size is always given upright
  links.push(`<link rel="apple-touch-startup-image" media="(device-width: ${width}px) and (device-height: ${height}px) and (-webkit-device-pixel-ratio: ${ratio}) and (orientation: ${way})" href="${path}">`);
}
await browser.close();

const page = new URL('index.html', WEB);
const html = readFileSync(page, 'utf8').replace(/<link rel="apple-touch-startup-image".*\n/g, '');
writeFileSync(page, html.replace(/(<link rel="apple-touch-icon".*\n)/, `$1${links.join('\n')}\n`));
