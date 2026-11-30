// =======================================
// Markdown 格式化
// =======================================

/** Markdown 行类型：content 段落行，blank 空行，tight 列表块内的行（只保留单换行），verbatim 原样保留 */
type MarkdownLineKind = 'content' | 'blank' | 'tight' | 'verbatim';

/** 围栏代码块起始行（``` 或 ~~~，最多 3 个前导空格） */
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** 围栏代码块结束行（结束围栏不能带 info string） */
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})\s*$/;

/** 缩进代码块（4 个空格或 Tab 开头） */
const INDENTED_CODE_RE = /^(?: {4,}|\t)/;

/** 列表项标记：- + * 或 1. 1) */
const LIST_ITEM_RE = /^\s*(?:[-+*]|\d{1,9}[.)])\s+/;

/** 带缩进的行（可能是列表项的续行） */
const INDENTED_LINE_RE = /^(?: +|\t)/;

/**
 * 从指定位置开始找第一个非空行的下标
 */
function nextNonBlankIndex(lines: string[], from: number): number {
  for (let i = from; i < lines.length; i++) {
    if (lines[i].trim() !== '') return i;
  }
  return -1;
}

/**
 * 标记每一行的类型：
 * 代码块、frontmatter、表格、数学公式块内部的行原样保留；
 * 列表项及其续行归为 tight，只保留单换行。
 */
function classifyMarkdownLines(lines: string[]): MarkdownLineKind[] {
  const kinds: MarkdownLineKind[] = [];
  let fence: { char: string; length: number } | null = null;
  let inFrontmatter = false;
  let inMathBlock = false;
  let inTable = false;
  let frontmatterAllowed = true;
  let inList = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // 原样保留的行：同时结束当前列表块
    const pushVerbatim = () => {
      inList = false;
      kinds.push('verbatim');
    };

    // 文件开头的 YAML frontmatter
    if (frontmatterAllowed) {
      if (trimmed === '') {
        kinds.push('blank');
        continue;
      }
      if (trimmed === '---') {
        inFrontmatter = true;
        frontmatterAllowed = false;
        pushVerbatim();
        continue;
      }
      frontmatterAllowed = false;
    }

    if (inFrontmatter) {
      if (trimmed === '---' || trimmed === '...') {
        inFrontmatter = false;
      }
      pushVerbatim();
      continue;
    }

    // 围栏代码块内部一律原样保留
    if (fence) {
      const close = line.match(FENCE_CLOSE_RE);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null;
      }
      pushVerbatim();
      continue;
    }

    const open = line.match(FENCE_OPEN_RE);
    if (open) {
      fence = { char: open[1][0], length: open[1].length };
      pushVerbatim();
      continue;
    }

    // 数学公式块 $$ ... $$
    if (trimmed === '$$') {
      inMathBlock = !inMathBlock;
      pushVerbatim();
      continue;
    }
    if (inMathBlock) {
      pushVerbatim();
      continue;
    }

    // 列表块：列表项之间、列表项与续行之间保持紧凑
    if (LIST_ITEM_RE.test(line)) {
      inList = true;
      kinds.push('tight');
      continue;
    }
    if (inList) {
      if (trimmed === '') {
        // 列表内部空行直接丢弃；只有后面不再是列表内容时才结束列表
        const nextIndex = nextNonBlankIndex(lines, i + 1);
        const stillInList = nextIndex !== -1
          && (LIST_ITEM_RE.test(lines[nextIndex]) || INDENTED_LINE_RE.test(lines[nextIndex]));
        inList = stillInList;
        kinds.push('blank');
        continue;
      }
      // 缩进续行、惰性续行都归入当前列表块
      kinds.push('tight');
      continue;
    }

    // 缩进代码块
    if (INDENTED_CODE_RE.test(line)) {
      pushVerbatim();
      continue;
    }

    // 表格：表头行 + 分隔行（| --- | :---: |）
    const nextLine = lines[i + 1];
    const isTableStart = line.includes('|')
      && nextLine !== undefined
      && nextLine.includes('-')
      && nextLine.includes('|')
      && /^[\s|:-]+$/.test(nextLine);
    if (isTableStart) {
      inTable = true;
      pushVerbatim();
      continue;
    }
    if (inTable) {
      if (trimmed !== '' && line.includes('|')) {
        pushVerbatim();
        continue;
      }
      inTable = false;
    }

    kinds.push(trimmed === '' ? 'blank' : 'content');
  }

  return kinds;
}

/**
 * 把 Markdown 正文中的一个或多个连续换行统一为两个换行（一个空行）。
 * 代码块（围栏/缩进）、frontmatter、表格、数学公式块内部保持原样；
 * 列表块内部（列表项之间、列表项与续行之间）只保留单个换行，不插空行；
 * 原有的 BOM、换行符风格（CRLF/LF）与末尾换行会被保留。
 * @param text 原始 Markdown 文本
 * @returns 归一化后的 Markdown 文本
 */
export function normalizeMarkdownLineBreaks(text: string): string {
  if (!text) return text;

  const bom = text.startsWith('\ufeff') ? '\ufeff' : '';
  const raw = bom ? text.slice(1) : text;
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const normalized = raw.replace(/\r\n?/g, '\n');
  const endsWithNewline = normalized.endsWith('\n');

  const lines = normalized.split('\n');
  // 末尾空串来自文件末尾换行，单独处理，不参与分块
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const kinds = classifyMarkdownLines(lines);
  const out: string[] = [];
  // 上一个非空行的类型：决定是否需要在当前行前补空行
  let prevKind: MarkdownLineKind | 'none' = 'none';

  const ensureBlank = () => {
    if (out.length > 0 && out[out.length - 1] !== '') {
      out.push('');
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const kind = kinds[i];

    if (kind === 'blank') {
      // 只保留原样区块内部的空行，其余空行由 ensureBlank 统一补齐
      const prev = i > 0 ? kinds[i - 1] : null;
      const next = i + 1 < kinds.length ? kinds[i + 1] : null;
      if (prev === 'verbatim' && next === 'verbatim') {
        out.push('');
      }
      continue;
    }

    if (kind === 'content') {
      ensureBlank();
      out.push(lines[i]);
      prevKind = 'content';
      continue;
    }

    if (kind === 'tight') {
      // 段落/代码块之后开始列表时补一个空行，列表内部保持单换行
      if (prevKind === 'content' || prevKind === 'verbatim') {
        ensureBlank();
      }
      out.push(lines[i]);
      prevKind = 'tight';
      continue;
    }

    // verbatim：紧跟在正文或列表后时补一个空行，区块内部保持紧凑
    if (prevKind === 'content' || prevKind === 'tight') {
      ensureBlank();
    }
    out.push(lines[i]);
    prevKind = 'verbatim';
  }

  // 去掉末尾多余空行，再按原文件的末尾换行习惯收尾
  while (out.length > 0 && out[out.length - 1] === '') {
    out.pop();
  }

  const result = out.join(eol);
  if (!endsWithNewline || result === '') {
    return bom + result;
  }
  return bom + result + eol;
}

/**
 * 格式化文件大小
 */
export function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B';

  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

/**
 * 格式化日期
 */
export function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleString();
}

/**
 * 计算文本字数（支持中英文）
 * @param text 要计算的文本
 * @returns 字数统计对象
 */
export function countText(text: string): { chars: number; words: number; chineseChars: number } {
  if (!text) {
    return { chars: 0, words: 0, chineseChars: 0 };
  }

  // 切行后每行trim再计算字符数
  const chars = text.split('\n').map(line => line.trim()).join('').length;

  // 匹配中文字符
  const chineseChars = (text.match(/[\u4e00-\u9fa5]/g) || []).length;

  // 匹配英文单词（由字母组成的连续序列）
  const words = (text.match(/[a-zA-Z]+/g) || []).length;

  return { chars, words, chineseChars };
}

/**
 * 获取当前选中的文本
 */
export function getSelectedText(): string {
  return window.getSelection()?.toString() || '';
}

/**
 * 截断文本并添加省略号
 */
export function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.substring(0, maxLength) + '...';
}

/**
 * 截短文本，确保查询词可见
 */
export function truncateTextWithQuery(text: string, maxLength: number, query: string): string {
  if (text.length <= maxLength) {
    return text;
  }

  // 查找查询词在文本中的位置
  const queryIndex = text.toLowerCase().indexOf(query.toLowerCase());

  if (queryIndex === -1) {
    // 如果没有找到查询词，直接截短
    return text.substring(0, maxLength - 3) + '...';
  }

  // 确保查询词在截短后的文本中可见
  const queryStart = queryIndex;
  const queryEnd = queryIndex + query.length;

  // 计算左右两侧应该保留的字符数
  const totalAvailable = maxLength - query.length - 3; // 3个字符用于省略号
  const leftAvailable = Math.floor(totalAvailable / 2);
  const rightAvailable = totalAvailable - leftAvailable;

  // 计算实际截取范围
  let start = Math.max(0, queryStart - leftAvailable);
  let end = Math.min(text.length, queryEnd + rightAvailable);

  // 调整以确保不超过总长度
  if (end - start > maxLength - 3) {
    if (start > 0) {
      start = Math.max(0, end - maxLength + 3);
    } else {
      end = Math.min(text.length, start + maxLength - 3);
    }
  }

  // 添加省略号
  let result = text.substring(start, end);
  if (start > 0) {
    result = '...' + result;
  }
  if (end < text.length) {
    result = result + '...';
  }

  return result;
}

/**
 * 读取文本文件内容并统计字符数
 * @param filePath 文件路径
 * @returns Promise<{ chars: number; words: number; chineseChars: number }>
 */
export async function getFileTextStats(filePath: string): Promise<{ chars: number; words: number; chineseChars: number }> {
  try {
    if (window.electronAPI && window.electronAPI.readFile) {
      const content = await window.electronAPI.readFile(filePath);
      return countText(content);
    } else {
      // 浏览器环境下的模拟
      console.warn('浏览器环境下无法读取文件内容');
      return { chars: 0, words: 0, chineseChars: 0 };
    }
  } catch (error) {
    console.error('读取文件内容失败:', error);
    return { chars: 0, words: 0, chineseChars: 0 };
  }
}