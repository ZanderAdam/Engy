import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { stripControlChars } from '../terminal-dispatch';

const PNG_SIGNATURE = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INFO_VALUE_MAX_CHARS = 200;
const SLUG_MAX_CHARS = 40;

const INFO_FIELDS = [
  ['Version', 'version'],
  ['Platform', 'platform'],
  ['Scene', 'scene'],
  ['Viewport', 'viewport'],
  ['Created at', 'created_at'],
  ['Game', 'game'],
] as const;

const optionalText = z
  .union([z.string(), z.number(), z.boolean()])
  .nullish()
  .transform((value) => (value == null ? '' : String(value)));

const reportSchema = z.object({
  report_id: z.string().regex(UUID_RE, 'must be a UUID'),
  text: z
    .string()
    .transform((value) => stripControlChars(value).trim())
    .pipe(z.string().min(1, 'must not be empty')),
  screenshot_png_base64: optionalText,
  version: optionalText,
  platform: optionalText,
  scene: optionalText,
  viewport: optionalText,
  created_at: optionalText,
  log: optionalText,
  game: optionalText,
});

export type GameReport = Omit<z.output<typeof reportSchema>, 'screenshot_png_base64'> & {
  screenshot: Buffer | null;
};

export class BadReport extends Error {}

function decodeScreenshot(encoded: string): Buffer | null {
  if (!encoded) return null;
  if (!BASE64_RE.test(encoded)) throw new BadReport("'screenshot_png_base64' is not valid base64");
  const image = Buffer.from(encoded, 'base64');
  if (!image.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new BadReport("'screenshot_png_base64' is not a PNG image");
  }
  return image;
}

export function parseReport(body: string): GameReport {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new BadReport('The body is not valid JSON');
  }
  const parsed = reportSchema.safeParse(json);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    const field = issue.path.join('.');
    throw new BadReport(field ? `'${field}': ${issue.message}` : 'The body must be a JSON object');
  }
  const { screenshot_png_base64: encoded, ...report } = parsed.data;
  return { ...report, screenshot: decodeScreenshot(encoded) };
}

function oneLine(value: string): string {
  return stripControlChars(value).replace(/\s+/g, ' ').trim().slice(0, INFO_VALUE_MAX_CHARS);
}

export function firstLine(text: string): string {
  return text.split('\n')[0].trim();
}

export function describeGame(report: GameReport): string {
  return INFO_FIELDS.map(([label, key]) => `${label}: ${oneLine(report[key]) || '-'}`).join('; ');
}

function makeReportDir(feedbackDir: string, text: string): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const time = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const slug = firstLine(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, SLUG_MAX_CHARS)
    .replace(/-+$/, '');
  const base = path.join(feedbackDir, `${time}-${slug || 'feedback'}`);
  for (let counter = 1; ; counter++) {
    const candidate = counter === 1 ? base : `${base}-${counter}`;
    try {
      fs.mkdirSync(candidate);
      return candidate;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

function tableCell(value: string): string {
  return oneLine(value).replaceAll('|', '\\|') || '-';
}

function renderReportMd(report: GameReport, files: string[]): string {
  const rows = [
    ['Received at', new Date().toISOString()],
    ...INFO_FIELDS.map(([label, key]) => [label, report[key]]),
    ['Files', files.join(', ')],
  ];
  const table = rows.map(([label, value]) => `| ${label} | ${tableCell(value)} |`).join('\n');
  return `# Game feedback\n\n${report.text}\n\n| Field | Value |\n| --- | --- |\n${table}\n`;
}

export function saveReport(projectDir: string, report: GameReport): string {
  const feedbackDir = path.join(projectDir, 'game-feedback');
  fs.mkdirSync(feedbackDir, { recursive: true });
  // Without .gdignore Godot imports every screenshot into a game that holds this folder.
  fs.writeFileSync(path.join(feedbackDir, '.gdignore'), '');
  fs.writeFileSync(path.join(feedbackDir, '.gitignore'), '*\n');

  const folder = makeReportDir(feedbackDir, report.text);
  const files = ['report.md'];
  if (report.screenshot) {
    fs.writeFileSync(path.join(folder, 'screenshot.png'), report.screenshot);
    files.push('screenshot.png');
  }
  if (report.log.trim()) {
    fs.writeFileSync(path.join(folder, 'log.txt'), report.log);
    files.push('log.txt');
  }
  fs.writeFileSync(path.join(folder, 'report.md'), renderReportMd(report, files));
  return folder;
}
