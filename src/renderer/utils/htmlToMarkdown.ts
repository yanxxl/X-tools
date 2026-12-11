/**
 * 富文本（HTML）转 Markdown
 *
 * 编辑器粘贴时，剪贴板通常同时提供 text/html（网页、Word、WPS、微信文章等）和 text/plain。
 * 直接粘贴纯文本会丢掉标题、列表、表格、加粗等结构，因此先把 HTML 转成 Markdown，
 * 保证粘贴进来的仍然是可以继续编辑的 Markdown 源码。
 */

import TurndownService from 'turndown';

/** 直接丢弃的标签：脚本、样式、嵌入内容等对 Markdown 没有意义，且往往带有大量无用的内联属性 */
const REMOVED_TAGS = [
    'script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'title',
    'iframe', 'object', 'embed', 'svg', 'canvas', 'video', 'audio'
];

/** Markdown 表格单元格内无法换行，用 <br> 代替 */
const CELL_BREAK = '<br>';

/** 单元格对齐方式 */
type CellAlignment = 'left' | 'right' | 'center' | '';

let service: TurndownService | null = null;

/**
 * 单元格内容单独转换：Markdown 表格的单元格只能是单行文本
 */
function convertTableCell(cell: HTMLTableCellElement): string {
    const text = getService().turndown(cell as unknown as HTMLElement).trim();
    return text
        .replace(/\n{2,}/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .join(CELL_BREAK)
        .replace(/\|/g, '\\|');
}

/**
 * 判断某一行是否是表头行（<thead> 内，或表格首行的单元格全是 <th>）
 */
function isHeadingRow(row: HTMLTableRowElement): boolean {
    const parent = row.parentElement;
    if (!parent) return false;
    if (parent.tagName === 'THEAD') return true;

    const isFirstRow = parent.firstElementChild === row
        && (parent.tagName === 'TABLE' || isFirstTbody(parent));
    return isFirstRow && Array.from(row.cells).every(cell => cell.tagName === 'TH');
}

function isFirstTbody(element: Element): boolean {
    if (element.tagName !== 'TBODY') return false;
    const previous = element.previousElementSibling;
    return !previous || previous.tagName === 'THEAD';
}

/**
 * 读取单元格的对齐方式：优先 align 属性，其次 style 里的 text-align
 */
function cellAlignment(cell: HTMLTableCellElement): CellAlignment {
    const align = (cell.getAttribute('align') || cell.style?.textAlign || '').toLowerCase();
    return align === 'left' || align === 'right' || align === 'center' ? align : '';
}

/**
 * 把一行拆成表格列：colspan 用空单元格补齐，不足的列同样补空
 */
function expandCells(row: HTMLTableRowElement, columns: number): string[] {
    const cells: string[] = [];
    for (const cell of Array.from(row.cells)) {
        cells.push(convertTableCell(cell));
        for (let i = 1; i < (cell.colSpan || 1); i++) {
            cells.push('');
        }
    }
    while (cells.length < columns) {
        cells.push('');
    }
    return cells.slice(0, columns);
}

/**
 * 整张表格转成 GFM 管道表格
 */
function buildTableMarkdown(table: HTMLTableElement): string {
    const rows = Array.from(table.rows);
    if (rows.length === 0) return '';

    const columns = rows.reduce((max, row) => {
        const count = Array.from(row.cells).reduce((sum, cell) => sum + Math.max(cell.colSpan || 1, 1), 0);
        return Math.max(max, count);
    }, 0);
    if (columns === 0) return '';

    const headingRow = isHeadingRow(rows[0]) ? rows[0] : null;
    const bodyRows = rows.slice(1);

    // GFM 表格必须有表头：原表格没有表头时（Word/WPS 的表格都是普通单元格），
    // 把第一行当作表头，避免多出一行空表头，表格内容本身也不会丢
    const headerCells = expandCells(headingRow ?? rows[0], columns);
    const alignments: CellAlignment[] = Array.from((headingRow ?? rows[0]).cells).flatMap(cell => {
        const align = headingRow ? cellAlignment(cell) : '';
        return [align, ...Array.from({ length: Math.max(cell.colSpan || 1, 1) - 1 }, () => align)];
    });
    const separators = Array.from({ length: columns }, (_, index) => {
        switch (alignments[index]) {
            case 'left': return ':---';
            case 'right': return '---:';
            case 'center': return ':---:';
            default: return '---';
        }
    });

    const lines = [
        `| ${headerCells.join(' | ')} |`,
        `| ${separators.join(' | ')} |`,
        ...bodyRows.map(row => `| ${expandCells(row, columns).join(' | ')} |`)
    ];
    return lines.join('\n');
}

function createService(): TurndownService {
    const instance = new TurndownService({
        headingStyle: 'atx',
        hr: '---',
        bulletListMarker: '-',
        codeBlockStyle: 'fenced',
        fence: '```',
        emDelimiter: '*',
        strongDelimiter: '**',
        linkStyle: 'inlined',
        // 代码块内的空格需要原样保留，否则多级缩进的代码会被压平
        preformattedCode: true
    });

    instance.remove(node => REMOVED_TAGS.includes(node.nodeName.toLowerCase()));

    // 删除线：GFM 只认 ~~文本~~，因此不用 turndown 默认的单波浪线
    instance.addRule('strikethrough', {
        filter: node => node.nodeName === 'DEL' || node.nodeName === 'S' || node.nodeName === 'STRIKE',
        replacement: content => `~~${content}~~`
    });

    // 任务列表：<li> 内的复选框转成 - [x] / - [ ]
    instance.addRule('taskListCheckbox', {
        filter: node => node.nodeName === 'INPUT'
            && (node as HTMLInputElement).type === 'checkbox'
            && node.parentElement?.tagName === 'LI',
        replacement: (_content, node) => (node as HTMLInputElement).checked ? '[x] ' : '[ ] '
    });

    // 表格：Turndown 默认会忽略表格结构，这里统一转成管道表格
    instance.addRule('table', {
        filter: node => node.nodeName === 'TABLE',
        replacement: (_content, node) => `\n\n${buildTableMarkdown(node as HTMLTableElement)}\n\n`
    });

    // 列表项：Word/WPS 会在 <li> 里再包一层 <p>，Turndown 默认会产生列表项之间的空行，
    // 这里把项内的段落压成单行，保持紧凑列表；缩进宽度跟随列表标记得出
    instance.addRule('listItem', {
        filter: 'li',
        replacement: (content, node, options) => {
            const parent = node.parentElement;
            const ordered = parent?.tagName === 'OL';
            const prefix = ordered
                ? `${(Number(parent?.getAttribute('start')) || 1) + Array.prototype.indexOf.call(parent.children, node)}. `
                : `${options.bulletListMarker} `;

            const body = content.replace(/\n{2,}/g, '\n').trim();
            const indented = body.replace(/\n/g, `\n${' '.repeat(prefix.length)}`);
            return prefix + indented + (node.nextSibling ? '\n' : '');
        }
    });

    return instance;
}

function getService(): TurndownService {
    if (!service) {
        service = createService();
    }
    return service;
}

/**
 * HTML 转 Markdown
 * 输入为空或不是 HTML 时原样返回，避免把纯文本当成 HTML 解析
 */
export function htmlToMarkdown(html: string): string {
    if (!html || html.indexOf('<') < 0) return html || '';

    const body = new DOMParser().parseFromString(html, 'text/html').body;
    if (!body) return '';

    const markdown = getService().turndown(body as unknown as HTMLElement);
    return markdown
        .replace(/\u00a0/g, ' ')        // Word/网页的 &nbsp; 转成普通空格
        .replace(/^[ \t]+$/gm, '')      // 列表项之间的纯空白行
        .replace(/\n{3,}/g, '\n\n')     // 多余空行压成一行空行
        .trim();
}
