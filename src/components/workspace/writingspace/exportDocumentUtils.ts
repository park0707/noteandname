import { sanitizeEditorHtml, parseCssColorToRgb } from '../../../lib/htmlSanitizer';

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

/**
 * Turndown (MIT)을 동적 import하여 HTML을 표준 Markdown으로 변환합니다.
 * 초기 번들 크기 및 에디터 런타임/IME에 영향을 주지 않습니다.
 */
export async function exportHtmlToMarkdown(docTitle: string, rawHtml: string): Promise<string> {
  const { default: TurndownService } = await import('turndown');
  const safeHtml = sanitizeEditorHtml(rawHtml || '');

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

  const bodyMd = turndown.turndown(safeHtml).replace(/\u200B/g, '').trim();
  return `# ${docTitle}\n\n${bodyMd}`;
}

/**
 * docx (MIT)을 동적 import하여 HTML 원고를 순수 클라이언트에서 표준 OpenXML(.docx) Blob으로 생성합니다.
 * 초기 번들 크기 및 에디터 런타임/IME에 영향을 주지 않습니다.
 */
export async function exportHtmlToDocxBlob(docTitle: string, rawHtml: string): Promise<Blob> {
  const docx = await import('docx');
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
