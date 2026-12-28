import { sanitizeEditorHtml, parseCssColorToRgb } from '../../../lib/htmlSanitizer';
import type { Episode } from '../types';

interface InlineStyleContext {
  bold?: boolean;
  italics?: boolean;
  underline?: boolean;
  strike?: boolean;
  font?: string;
  sizeHalfPoints?: number;
  colorHex?: string;
  bgColorHex?: string;
}

function cssColorToHex6(raw: string | null | undefined): string | undefined {
  const parsed = parseCssColorToRgb(raw);
  if (!parsed || parsed.a <= 0) return undefined;
  const toHex = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0');
  return `${toHex(parsed.r)}${toHex(parsed.g)}${toHex(parsed.b)}`.toUpperCase();
}

function getHexLuma(hex6: string): number | null {
  const r = parseInt(hex6.slice(0, 2), 16);
  const g = parseInt(hex6.slice(2, 4), 16);
  const b = parseInt(hex6.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * 흰 배경 문서(.docx)에서 식별이 불가능한 초고명도 글자색(예: #EDEDEF, #FFFFFF 등) 여부를 판별합니다.
 */
function isTooLightForWhitePaper(hex6: string): boolean {
  const r = parseInt(hex6.slice(0, 2), 16);
  const g = parseInt(hex6.slice(2, 4), 16);
  const b = parseInt(hex6.slice(4, 6), 16);
  const luma = getHexLuma(hex6);
  if (luma === null) return false;
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  return (luma >= 210 && chroma <= 32) || luma >= 240;
}

function parseFontSizeToHalfPoints(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase();
  const pxMatch = trimmed.match(/^(\d+(?:\.\d+)?)px$/);
  if (pxMatch) {
    const px = parseFloat(pxMatch[1]);
    if (Number.isFinite(px) && px > 0) {
      // 1px = 0.75pt, docx size is in half-points (1pt = 2 half-points => 1px = 1.5 half-points)
      return Math.max(8, Math.min(200, Math.round(px * 1.5)));
    }
  }
  const ptMatch = trimmed.match(/^(\d+(?:\.\d+)?)pt$/);
  if (ptMatch) {
    const pt = parseFloat(ptMatch[1]);
    if (Number.isFinite(pt) && pt > 0) {
      return Math.max(8, Math.min(200, Math.round(pt * 2)));
    }
  }
  return undefined;
}

function parseMarginLeftPx(el: HTMLElement): number {
  const raw = el.style.marginLeft || el.style.paddingLeft || '';
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)px$/i);
  if (!match) return 0;
  const px = parseFloat(match[1]);
  return Number.isFinite(px) && px > 0 ? px : 0;
}

function cleanFontFamilyName(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const first = raw.split(',')[0]?.replace(/['"]/g, '').trim();
  return first && first.length > 0 ? first : undefined;
}

async function createConfiguredTurndownService() {
  const { default: TurndownService } = await import('turndown');

  const turndown = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
    strongDelimiter: '**',
  });

  turndown.addRule('strikethrough', {
    filter: ['del', 's'],
    replacement: content => (content ? `~~${content}~~` : ''),
  });

  turndown.addRule('novelaDivider', {
    filter: node =>
      node.nodeName === 'P' &&
      node instanceof HTMLElement &&
      node.classList.contains('novela-divider-text'),
    replacement: content => {
      const trimmed = content.trim();
      return trimmed ? `\n\n${trimmed}\n\n` : '\n\n---\n\n';
    },
  });

  return turndown;
}

/**
 * Turndown (MIT)을 동적 import하여 HTML을 표준 Markdown으로 변환합니다.
 * 초기 번들 크기 및 에디터 런타임/IME에 영향을 주지 않습니다.
 */
export async function exportHtmlToMarkdown(docTitle: string, rawHtml: string): Promise<string> {
  const turndown = await createConfiguredTurndownService();
  const safeHtml = sanitizeEditorHtml(rawHtml || '');
  const bodyMd = turndown.turndown(safeHtml).replace(/\u200B/g, '').trim();
  return `# ${docTitle}\n\n${bodyMd}`;
}

/**
 * 에디터 HTML을 문단 개행이 보존된 순수 텍스트(.txt)로 안전 변환합니다.
 */
export function convertHtmlToPlainTextForExport(rawHtml: string): string {
  const safeHtml = sanitizeEditorHtml(rawHtml || '');
  if (!safeHtml) return '';

  const withBreaks = safeHtml
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|li|blockquote)>/gi, '\n\n')
    .replace(/<hr\s*\/?>/gi, '\n---\n\n');

  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(withBreaks, 'text/html');
    return (doc.body.textContent || '')
      .replace(/\u200B/g, '')
      .replace(/\u00A0/g, ' ')
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  return withBreaks
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\u200B/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function escapeWindowsReservedName(name: string): string {
  return WINDOWS_RESERVED_NAMES.test(name)
    ? name.replace(/^([^.]+)/, '$1_')
    : name;
}

function stripControlCharacters(input: string): string {
  let result = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    result += code < 32 ? '_' : input[i];
  }
  return result;
}

/**
 * Windows/macOS/Linux 파일 다운로드 시 금지 문자 및 Windows 예약어를 치환하고 길이를 제한합니다.
 */
export function sanitizeExportFileName(raw: string | null | undefined, fallback = 'Untitled'): string {
  const cleaned = stripControlCharacters(raw || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
    .slice(0, 100)
    .trim();
  if (!cleaned) return fallback;
  return escapeWindowsReservedName(cleaned);
}

/**
 * OS(Windows/macOS/Linux) 및 ZIP 경로에서 안전한 파일/폴더 세그먼트 이름을 생성합니다.
 */
export function sanitizeZipPathSegment(raw: string | null | undefined, fallback: string): string {
  const cleaned = stripControlCharacters(raw || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');

  if (!cleaned) return fallback;
  const shortened = Array.from(cleaned).slice(0, 80).join('').replace(/[.\s]+$/g, '');
  if (!shortened) return fallback;
  return escapeWindowsReservedName(shortened);
}

export interface ProjectZipBackupOptions {
  projectName?: string;
  episodes: Episode[];
  format: 'txt' | 'md' | 'docx';
  liveEpisodeOverride?: {
    id: string;
    title?: string;
    html: string;
  } | null;
}

export interface ProjectZipBackupResult {
  blob: Blob;
  exportedCount: number;
  suggestedFileName: string;
}

interface OrderedZipEntry {
  episode: Episode;
  folderSegments: string[];
}

interface CollectedZipStructure {
  entries: OrderedZipEntry[];
  folderPaths: string[][];
}

function sortEpisodesInLevel(items: Episode[]): Episode[] {
  return [...items].sort((a, b) => {
    if (a.isFolder && !b.isFolder) return -1;
    if (!a.isFolder && b.isFolder) return 1;
    const aHasOrder = a.orderIndex !== undefined;
    const bHasOrder = b.orderIndex !== undefined;
    if (aHasOrder && bHasOrder && a.orderIndex !== b.orderIndex) {
      return a.orderIndex! - b.orderIndex!;
    }
    if (aHasOrder !== bHasOrder) {
      return aHasOrder ? -1 : 1;
    }
    return a.title.localeCompare(b.title, 'ko', { numeric: true, sensitivity: 'base' });
  });
}

function collectOrderedActiveEpisodesWithFolders(episodes: Episode[]): CollectedZipStructure {
  const activeItems = episodes.filter(ep => !ep.deletedAt);
  const activeFolderById: { [id: string]: Episode } = {};
  activeItems.forEach(item => {
    if (item.isFolder) {
      activeFolderById[item.id] = item;
    }
  });

  const visitedFolders = new Set<string>();
  const visitedDocIds = new Set<string>();
  const orderedEntries: OrderedZipEntry[] = [];
  const orderedFolderPaths: string[][] = [];
  // 루트 레벨 일반 폴더와 순환 구제 폴더가 동일 이름으로 병합되지 않도록 공용 Set 사용
  const rootUsedFolderNames = new Set<string>();

  const getUniqueFolderName = (
    rawTitle: string,
    usedSiblingNames: Set<string>
  ): string => {
    const base = sanitizeZipPathSegment(rawTitle, '폴더');
    let candidate = base;
    let suffix = 2;
    while (usedSiblingNames.has(candidate.toLowerCase())) {
      candidate = `${base} (${suffix})`;
      suffix += 1;
    }
    usedSiblingNames.add(candidate.toLowerCase());
    return candidate;
  };

  const traverse = (parentId: string | null, folderSegments: string[]) => {
    const children = activeItems.filter(item => {
      if (parentId === null) {
        // 루트 항목 + 삭제·누락된 상위 폴더를 참조하는 고아 항목을 루트로 안전 구제
        return !item.parentId || !activeFolderById[item.parentId];
      }
      return item.parentId === parentId;
    });

    const sorted = sortEpisodesInLevel(children);
    const usedFolderNames = parentId === null ? rootUsedFolderNames : new Set<string>();

    sorted.forEach(item => {
      if (item.isFolder) {
        if (visitedFolders.has(item.id)) return;
        visitedFolders.add(item.id);
        const uniqueFolder = getUniqueFolderName(item.title, usedFolderNames);
        const nextSegments = [...folderSegments, uniqueFolder];
        orderedFolderPaths.push(nextSegments);
        traverse(item.id, nextSegments);
      } else {
        if (visitedDocIds.has(item.id)) return;
        visitedDocIds.add(item.id);
        orderedEntries.push({
          episode: item,
          folderSegments,
        });
      }
    });
  };

  traverse(null, []);

  // 순환 참조(A -> B -> A) 등으로 루트에서 도달하지 못한 활성 폴더/회차도 단 1건도 누락하지 않고 보존
  const unvisitedFolders = sortEpisodesInLevel(
    activeItems.filter(item => item.isFolder && !visitedFolders.has(item.id))
  );
  unvisitedFolders.forEach(folder => {
    if (visitedFolders.has(folder.id)) return;
    visitedFolders.add(folder.id);
    const uniqueFolder = getUniqueFolderName(folder.title, rootUsedFolderNames);
    const rescuedSegments = [uniqueFolder];
    orderedFolderPaths.push(rescuedSegments);
    traverse(folder.id, rescuedSegments);
  });

  const unvisitedDocs = sortEpisodesInLevel(
    activeItems.filter(item => !item.isFolder && !visitedDocIds.has(item.id))
  );
  unvisitedDocs.forEach(doc => {
    if (visitedDocIds.has(doc.id)) return;
    visitedDocIds.add(doc.id);
    orderedEntries.push({
      episode: doc,
      folderSegments: [],
    });
  });

  return {
    entries: orderedEntries,
    folderPaths: orderedFolderPaths,
  };
}

/**
 * fflate (MIT)을 동적 import하여 현재 프로젝트의 모든 활성 회차와 폴더(빈 폴더 포함)를
 * 폴더 계층 및 순번 구조 그대로 .txt / .md / .docx ZIP 아카이브로 생성합니다.
 */
export async function exportProjectEpisodesToZipBlob(
  options: ProjectZipBackupOptions
): Promise<ProjectZipBackupResult> {
  const { projectName, episodes, format, liveEpisodeOverride } = options;

  const { entries: orderedEntries, folderPaths } = collectOrderedActiveEpisodesWithFolders(episodes);
  const now = new Date();
  const dateStamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}`;
  const safeProjectName = sanitizeExportFileName(
    sanitizeZipPathSegment(projectName, 'Novelflow_작품'),
    'Novelflow_작품'
  );
  const rawZipBaseName = `${safeProjectName}_백업_${dateStamp}_${format.toUpperCase()}`;
  const suggestedFileName = `${sanitizeExportFileName(rawZipBaseName, `Novelflow_백업_${dateStamp}_${format.toUpperCase()}`)}.zip`;

  if (orderedEntries.length === 0 && folderPaths.length === 0) {
    return {
      blob: new Blob([], { type: 'application/zip' }),
      exportedCount: 0,
      suggestedFileName,
    };
  }

  const [{ zipSync, strToU8 }, turndown, docxModule] = await Promise.all([
    import('fflate'),
    format === 'md' ? createConfiguredTurndownService() : Promise.resolve(null),
    format === 'docx' ? import('docx') : Promise.resolve(null),
  ]);

  const padWidth = Math.max(2, String(Math.max(1, orderedEntries.length)).length);
  const extension = format === 'md' ? 'md' : format === 'docx' ? 'docx' : 'txt';
  const usedPathsLower = new Set<string>();
  const zipInput: Record<string, Uint8Array | [Uint8Array, { level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 }]> = {};

  // 모든 활성 폴더(빈 폴더 및 중첩 폴더 포함)에 표준 ZIP 디렉터리 엔트리(Store, level 0) 명시 기록
  folderPaths.forEach(segments => {
    let acc = '';
    segments.forEach(seg => {
      acc = acc ? `${acc}/${seg}` : seg;
      const lower = acc.toLowerCase();
      if (!usedPathsLower.has(lower)) {
        usedPathsLower.add(lower);
        zipInput[`${acc}/`] = [new Uint8Array(0), { level: 0 }];
      }
    });
  });

  // 혹시 문서 경로에만 존재하는 상위 폴더가 있다면 동일하게 충돌 방지 집합에 등록
  orderedEntries.forEach(entry => {
    let acc = '';
    entry.folderSegments.forEach(seg => {
      acc = acc ? `${acc}/${seg}` : seg;
      const lower = acc.toLowerCase();
      if (!usedPathsLower.has(lower)) {
        usedPathsLower.add(lower);
        zipInput[`${acc}/`] = [new Uint8Array(0), { level: 0 }];
      }
    });
  });

  for (let index = 0; index < orderedEntries.length; index += 1) {
    const entry = orderedEntries[index];
    const isLiveOverride =
      Boolean(liveEpisodeOverride) && liveEpisodeOverride?.id === entry.episode.id;
    const rawTitle =
      (isLiveOverride && liveEpisodeOverride?.title?.trim()) ||
      entry.episode.title ||
      '제목 없음';
    const rawHtml =
      isLiveOverride && liveEpisodeOverride !== null && liveEpisodeOverride !== undefined
        ? liveEpisodeOverride.html
        : entry.episode.content || '';

    const orderPrefix = String(index + 1).padStart(padWidth, '0');
    const safeTitle = sanitizeZipPathSegment(rawTitle, '제목 없음');
    const dirPrefix =
      entry.folderSegments.length > 0 ? `${entry.folderSegments.join('/')}/` : '';

    let filePath = `${dirPrefix}${orderPrefix}_${safeTitle}.${extension}`;
    let collisionSuffix = 2;
    while (usedPathsLower.has(filePath.toLowerCase())) {
      filePath = `${dirPrefix}${orderPrefix}_${safeTitle} (${collisionSuffix}).${extension}`;
      collisionSuffix += 1;
    }
    usedPathsLower.add(filePath.toLowerCase());

    if (format === 'docx' && docxModule) {
      const docxBlob = await buildDocxBlobWithModule(docxModule, rawTitle, rawHtml);
      zipInput[filePath] = [new Uint8Array(await docxBlob.arrayBuffer()), { level: 0 }];
    } else if (format === 'md' && turndown) {
      const safeHtml = sanitizeEditorHtml(rawHtml);
      const bodyMd = turndown.turndown(safeHtml).replace(/\u200B/g, '').trim();
      zipInput[filePath] = strToU8(`# ${rawTitle}\n\n${bodyMd}`);
    } else {
      zipInput[filePath] = strToU8(convertHtmlToPlainTextForExport(rawHtml));
    }
  }

  // .docx 및 빈 디렉터리 엔트리는 Store(level 0), 텍스트/마크다운은 level 6 압축 적용
  const zippedBytes = zipSync(zipInput, { level: format === 'docx' ? 0 : 6 });
  const blob = new Blob([new Uint8Array(zippedBytes)], { type: 'application/zip' });

  return {
    blob,
    exportedCount: orderedEntries.length + folderPaths.length,
    suggestedFileName,
  };
}

type DocxModule = typeof import('docx');

async function buildDocxBlobWithModule(
  docx: DocxModule,
  docTitle: string,
  rawHtml: string
): Promise<Blob> {
  const {
    Document,
    Packer,
    Paragraph,
    TextRun,
    HeadingLevel,
    AlignmentType,
    BorderStyle,
    ShadingType,
    UnderlineType,
  } = docx;

  const safeHtml = sanitizeEditorHtml(rawHtml || '');
  const parser = new DOMParser();
  const parsedDoc = parser.parseFromString(safeHtml, 'text/html');

  const resolveAlignment = (el: HTMLElement) => {
    const align = (el.style.textAlign || '').toLowerCase();
    if (align === 'center') return AlignmentType.CENTER;
    if (align === 'right') return AlignmentType.RIGHT;
    if (align === 'justify') return AlignmentType.JUSTIFIED;
    return AlignmentType.LEFT;
  };

  const collectRuns = (
    node: Node,
    ctx: InlineStyleContext,
    runs: InstanceType<typeof TextRun>[]
  ) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent || '').replace(/\u200B/g, '');
      if (!text) return;
      // 흰 종이(.docx)에서 안 보이는 초고명도 글자색(#EDEDEF 등)은 배경이 없거나 밝은 형광펜 배경일 때 기본 검정(자동)으로 보정
      const bgLuma = ctx.bgColorHex ? getHexLuma(ctx.bgColorHex) : null;
      const isOnLightSurface = !ctx.bgColorHex || (bgLuma !== null && bgLuma >= 180);
      const resolvedColorHex =
        ctx.colorHex && isTooLightForWhitePaper(ctx.colorHex) && isOnLightSurface
          ? undefined
          : ctx.colorHex;
      runs.push(
        new TextRun({
          text,
          bold: ctx.bold || undefined,
          italics: ctx.italics || undefined,
          strike: ctx.strike || undefined,
          underline: ctx.underline ? { type: UnderlineType.SINGLE } : undefined,
          font: ctx.font || 'Nanum Gothic',
          size: ctx.sizeHalfPoints ?? 24,
          color: resolvedColorHex,
          shading: ctx.bgColorHex
            ? {
                type: ShadingType.CLEAR,
                color: 'auto',
                fill: ctx.bgColorHex,
              }
            : undefined,
        })
      );
      return;
    }

    if (!(node instanceof HTMLElement)) return;

    const tag = node.tagName.toLowerCase();
    if (tag === 'br') {
      runs.push(new TextRun({ break: 1 }));
      return;
    }

    const nextCtx: InlineStyleContext = { ...ctx };
    if (tag === 'strong' || tag === 'b') nextCtx.bold = true;
    if (tag === 'em' || tag === 'i') nextCtx.italics = true;
    if (tag === 'u') nextCtx.underline = true;
    if (tag === 's' || tag === 'del' || tag === 'strike') nextCtx.strike = true;

    const styleFont = cleanFontFamilyName(node.style.fontFamily);
    if (styleFont) nextCtx.font = styleFont;

    const styleSize = parseFontSizeToHalfPoints(node.style.fontSize);
    if (styleSize) nextCtx.sizeHalfPoints = styleSize;

    const styleColor = cssColorToHex6(node.style.color);
    if (styleColor) nextCtx.colorHex = styleColor;

    const styleBg = cssColorToHex6(node.style.backgroundColor);
    if (styleBg) nextCtx.bgColorHex = styleBg;

    if (node.style.fontWeight === 'bold' || parseInt(node.style.fontWeight, 10) >= 600) {
      nextCtx.bold = true;
    }
    if (node.style.fontStyle === 'italic') {
      nextCtx.italics = true;
    }

    node.childNodes.forEach(child => collectRuns(child, nextCtx, runs));
  };

  const paragraphs: InstanceType<typeof Paragraph>[] = [
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 280 },
      children: [
        new TextRun({
          text: docTitle,
          bold: true,
          font: 'Nanum Gothic',
          size: 36,
        }),
      ],
    }),
  ];

  const appendBlockElement = (el: HTMLElement, extraCtx: InlineStyleContext = {}) => {
    const tag = el.tagName.toLowerCase();

    if (tag === 'hr') {
      paragraphs.push(
        new Paragraph({
          spacing: { before: 180, after: 180 },
          border: {
            bottom: {
              color: 'CBD5E1',
              style: BorderStyle.SINGLE,
              size: 6,
              space: 4,
            },
          },
          children: [],
        })
      );
      return;
    }

    if (tag === 'ul' || tag === 'ol') {
      const items = Array.from(el.children).filter(
        (c): c is HTMLElement => c instanceof HTMLElement && c.tagName.toLowerCase() === 'li'
      );
      items.forEach((li, idx) => {
        const runs: InstanceType<typeof TextRun>[] = [];
        const prefix = tag === 'ol' ? `${idx + 1}. ` : '• ';
        runs.push(
          new TextRun({
            text: prefix,
            font: 'Nanum Gothic',
            size: 24,
          })
        );
        li.childNodes.forEach(child => collectRuns(child, extraCtx, runs));
        paragraphs.push(
          new Paragraph({
            alignment: resolveAlignment(li),
            indent: { left: 360 },
            spacing: { after: 120, line: 360 },
            children: runs,
          })
        );
      });
      return;
    }

    if (tag === 'blockquote') {
      const innerBlocks = Array.from(el.children).filter(
        (c): c is HTMLElement => c instanceof HTMLElement && /^(p|div)$/i.test(c.tagName)
      );
      const quoteTargets = innerBlocks.length > 0 ? innerBlocks : [el];
      quoteTargets.forEach(target => {
        const runs: InstanceType<typeof TextRun>[] = [];
        target.childNodes.forEach(child =>
          collectRuns(child, { ...extraCtx, italics: true }, runs)
        );
        paragraphs.push(
          new Paragraph({
            alignment: resolveAlignment(target),
            indent: { left: 480 },
            spacing: { before: 120, after: 160, line: 360 },
            border: {
              left: {
                color: '5E6AD2',
                style: BorderStyle.SINGLE,
                size: 18,
                space: 10,
              },
            },
            children: runs,
          })
        );
      });
      return;
    }

    const isDivider = el.classList.contains('novela-divider-text');
    const runs: InstanceType<typeof TextRun>[] = [];
    const baseCtx: InlineStyleContext = isDivider
      ? { ...extraCtx, bold: true }
      : extraCtx;
    el.childNodes.forEach(child => collectRuns(child, baseCtx, runs));

    const headingMap: Record<string, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
      h1: HeadingLevel.HEADING_1,
      h2: HeadingLevel.HEADING_2,
      h3: HeadingLevel.HEADING_3,
      h4: HeadingLevel.HEADING_4,
    };

    const marginLeftPx = parseMarginLeftPx(el);
    paragraphs.push(
      new Paragraph({
        heading: headingMap[tag],
        alignment: isDivider ? AlignmentType.CENTER : resolveAlignment(el),
        indent: marginLeftPx > 0 ? { left: Math.round(marginLeftPx * 15) } : undefined,
        spacing: isDivider
          ? { before: 240, after: 240, line: 360 }
          : { after: 160, line: 360 },
        children: runs,
      })
    );
  };

  parsedDoc.body.childNodes.forEach(node => {
    if (node instanceof HTMLElement) {
      appendBlockElement(node);
    } else if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent || '').replace(/\u200B/g, '').trim();
      if (text) {
        paragraphs.push(
          new Paragraph({
            spacing: { after: 160, line: 360 },
            children: [new TextRun({ text, font: 'Nanum Gothic', size: 24 })],
          })
        );
      }
    }
  });

  const document = new Document({
    title: docTitle,
    creator: 'Novelflow',
    sections: [
      {
        children: paragraphs,
      },
    ],
  });

  return Packer.toBlob(document);
}

/**
 * docx (MIT)을 동적 import하여 HTML 원고를 순수 클라이언트에서 표준 OpenXML(.docx) Blob으로 생성합니다.
 * 초기 번들 크기 및 에디터 런타임/IME에 영향을 주지 않습니다.
 */
export async function exportHtmlToDocxBlob(docTitle: string, rawHtml: string): Promise<Blob> {
  const docx = await import('docx');
  return buildDocxBlobWithModule(docx, docTitle, rawHtml);
}
