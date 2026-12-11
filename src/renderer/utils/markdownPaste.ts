/**
 * Markdown 编辑器的富文本粘贴支持
 *
 * 浏览器默认只取剪贴板的纯文本（text/plain），从网页、Word、WPS 复制过来的
 * 标题、列表、表格、加粗等结构会全部丢失。这里在粘贴时读取 text/html，
 * 先转成 Markdown 再插入，纯文本粘贴仍交给 CodeMirror 默认处理。
 */

import { EditorView } from '@codemirror/view';
import { htmlToMarkdown } from './htmlToMarkdown';

export const markdownPaste = EditorView.domEventHandlers({
    paste: (event, view) => {
        if (view.state.readOnly) return false;

        const data = event.clipboardData;
        if (!data) return false;

        // 只有剪贴板带 HTML（富文本）时才接管，纯文本/文件粘贴保持默认行为
        const html = data.getData('text/html');
        if (!html || html.indexOf('<') < 0) return false;

        let markdown: string;
        try {
            markdown = htmlToMarkdown(html);
        } catch (err) {
            console.error('富文本转 Markdown 失败，回退到默认粘贴:', err);
            return false;
        }

        // 转换不出内容时退回纯文本，避免粘贴出空白
        if (!markdown.trim()) {
            markdown = data.getData('text/plain') || '';
            if (!markdown) return false;
        }

        view.dispatch({
            ...view.state.replaceSelection(markdown),
            userEvent: 'input.paste',
            scrollIntoView: true
        });
        return true;
    }
});
