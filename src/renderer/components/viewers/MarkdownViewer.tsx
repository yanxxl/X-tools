import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { MenuProps } from 'antd';
import { Button, Dropdown, Empty, Flex, Input, message, Space, Spin, Splitter, Tag, Tooltip } from 'antd';
import {
    CodeOutlined,
    CopyOutlined,
    DownOutlined,
    EditOutlined,
    EyeOutlined,
    FileTextOutlined,
    NodeCollapseOutlined,
    NodeExpandOutlined,
    PushpinFilled,
    PushpinOutlined,
    RightOutlined,
    SearchOutlined
} from '@ant-design/icons';
import rehypeMermaid from 'rehype-mermaid';
import {
    buildOutline,
    FlatHeading,
    LARGE_FILE_THRESHOLD,
    MarkdownBlocksResult,
    OutlineItem,
    parseMarkdownBlocks,
    setMermaidPlugin,
    splitMarkdownSegments
} from '@shared/utils/markdown';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import 'highlight.js/styles/github.css';
import './MarkdownViewer.css';
import 'katex/dist/katex.min.css';
import { Center } from "../common/Center";
import { Container } from "../common/Container";
import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import Speaker from "../common/Speaker";
import PageSearch from "../common/PageSearch";
import EditorSearch, { searchHighlightField } from "../common/EditorSearch";
import { FontSizeAdjuster } from "../common/FontSizeAdjuster";
import "../common/EditorSearch.css";
import { markdownPaste } from '../../utils/markdownPaste';
import { EditableFilePath } from '../common/EditableFilePath';
import { useAppContext } from '../../contexts/AppContext';
import { useTheme } from '../../contexts/ThemeContext';

interface MarkdownViewerProps {
    filePath: string;
    fileName: string;
    initialLine?: number;
}

// Mermaid 渲染依赖浏览器环境，在主进程线程池中无法使用，这里注册给渲染进程侧的解析兜底路径
setMermaidPlugin(rehypeMermaid);

/** 每帧用于插入 DOM 的时间预算（毫秒），保证渐进渲染期间界面不冻结 */
const RENDER_FRAME_BUDGET = 12;

/** 分段解析时首段的目标大小（字符）：首段更小，尽快渲染出首屏内容 */
const FIRST_SEGMENT_SIZE = 24 * 1024;

/** 分段解析时后续各段的目标大小（字符） */
const SEGMENT_SIZE = 384 * 1024;

/** 分段解析的并发度：允许多段同时解析，缩短整体完成时间 */
const PARSE_CONCURRENCY = 2;

/** 大纲树的一行（已完成折叠/筛选后的可见项） */
interface OutlineRow {
    item: OutlineItem;
    depth: number;
    hasChildren: boolean;
    collapsed: boolean;
    matched: boolean;
}

/**
 * 收集当前可见且处于折叠状态的可展开节点
 * 祖先已折叠的节点不可见，不计入本次“展开一层”的范围
 */
function collectVisibleCollapsedIds(items: OutlineItem[], collapsedIds: Set<string>): string[] {
    const result: string[] = [];
    const walk = (nodes: OutlineItem[]) => {
        for (const node of nodes) {
            if (!node.children || node.children.length === 0) continue;
            if (collapsedIds.has(node.id)) {
                result.push(node.id);
            } else {
                walk(node.children);
            }
        }
    };
    walk(items);
    return result;
}

export const MarkdownViewer: React.FC<MarkdownViewerProps> = ({ filePath, fileName, initialLine }) => {
    const { setCurrentFile } = useAppContext();
    const { isDark } = useTheme();

    // ============================== State Management ==============================
    const [loading, setLoading] = useState(true);          // 文件读取中
    const [stage, setStage] = useState<'reading' | 'parsing' | 'done'>('reading');
    const [parseDone, setParseDone] = useState(0);         // 已解析并追加的段数
    const [parseTotal, setParseTotal] = useState(0);       // 总段数（大文件分段解析）
    const [firstPaint, setFirstPaint] = useState(false);   // 首屏内容是否已出现
    const [content, setContent] = useState('');            // 编辑器内容（仅在需要时更新）
    const [outline, setOutline] = useState<OutlineItem[]>([]);
    const [viewMode, setViewMode] = useState<'rendered' | 'source'>('rendered');
    const [error, setError] = useState<string | null>(null);
    const [editorView, setEditorView] = useState<any>(null);
    const [liteMode, setLiteMode] = useState(false);       // 大文件精简模式
    const [emptyDoc, setEmptyDoc] = useState(false);       // 文档没有任何可渲染内容（空文件/纯空白）
    const [reloadToken, setReloadToken] = useState(0);     // 外部修改文件内容后自增，触发重新读取
    const [sidebarWidth, setSidebarWidth] = useState<number>(() =>
        storage.get<number>(STORAGE_KEYS.MARKDOWN_SIDEBAR_WIDTH, 250)
    );
    const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set()); // 已折叠的大纲节点
    const [outlineFilter, setOutlineFilter] = useState('');                   // 大纲筛选关键词
    const [showOutlineFilter, setShowOutlineFilter] = useState(false);        // 是否显示大纲筛选输入框
    const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null); // 当前高亮的大纲项
    const [followScroll, setFollowScroll] = useState<boolean>(() =>
        storage.get<boolean>(STORAGE_KEYS.MARKDOWN_OUTLINE_FOLLOW_SCROLL, true)
    ); // 滚动锁定：内容滚动时同步高亮当前标题


    // ============================== Refs ==============================
    const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const lastSavedContentRef = useRef<string>('');
    const editorRef = useRef<any>(null);
    const previewContainerRef = useRef<HTMLDivElement>(null);
    const outlineListRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<string>('');        // 当前原文（避免大字符串反复进 state）
    const queueRef = useRef<{ items: string[]; index: number }>({ items: [], index: 0 }); // 待挂载的 HTML 分片队列
    const allChunksRef = useRef<string[]>([]);    // 已解析的全部分片，用于切回预览模式时重建 DOM
    const headingsRef = useRef<FlatHeading[]>([]); // 累积的扁平标题，用于构建大纲
    const mountedCountRef = useRef(0);            // 已挂载的分片数量
    const parseDoneRef = useRef(false);           // 所有段是否解析完成
    const firstPaintRef = useRef(false);          // 首屏是否已挂载（避免重复 setState）
    const renderTokenRef = useRef(0);             // 渲染令牌，用于丢弃过期的解析/渲染任务
    const rafRef = useRef<number | null>(null);   // 渐进渲染的动画帧
    const pendingScrollTopRef = useRef<number | null>(null); // 渲染完成后要恢复的滚动位置
    const dirtyRef = useRef(false);               // 编辑后预览是否需要刷新
    const isLargeRef = useRef(false);             // 当前文档是否为大文件
    const viewModeRef = useRef(viewMode);         // 供防抖回调读取最新视图模式
    const outlineAutoScrollRef = useRef(false);   // 点击大纲跳转期间暂停大纲自动滚动
    const releaseOutlineAutoScrollRef = useRef<(() => void) | null>(null); // 结束暂停的清理函数

    // ============================== View Mode Switching ==============================
    // 切到编辑模式：把最新原文同步给编辑器，避免重新挂载后显示编辑前的内容。
    // 注意：这里不能只在 dirty 时同步——dirty 标记会在切回预览时被消费掉，
    // 否则"编辑 → 预览 → 再编辑"时编辑器会挂载出编辑前的旧内容。
    const showSource = () => {
        if (viewModeRef.current === 'rendered') {
            setContent(contentRef.current);
        }
        setViewMode('source');
    };

    // 切到预览模式：若内容已修改，会在视图模式变化的副作用中重新解析
    const showRendered = () => {
        setViewMode('rendered');
    };

    // ============================== Keyboard Event Handlers ==============================
    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            // Ctrl+E 或 Cmd+E 切换预览/编辑模式
            if (event.key === 'e' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                if (viewModeRef.current === 'rendered') {
                    showSource();
                } else {
                    showRendered();
                }
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, []);

    // ============================== Markdown Parsing ==============================
    /**
     * 解析 Markdown：优先交给主进程线程池执行，避免渲染进程被长时间阻塞
     */
    const parseMarkdownRemote = async (text: string, path: string, lite: boolean, idPrefix = '') => {
        if (window.electronAPI?.parseMarkdownBlocks) {
            try {
                return await window.electronAPI.parseMarkdownBlocks(text, path, lite, idPrefix);
            } catch (err) {
                console.error('后台解析 Markdown 失败，回退到渲染进程解析:', err);
            }
        }
        // 浏览器环境或线程池不可用时的兜底
        return await parseMarkdownBlocks(text, path, lite, idPrefix);
    };

    /**
     * 累积一批解析结果：合并标题并更新大纲
     */
    const applyResult = (result: MarkdownBlocksResult) => {
        const headings = result.headings;
        if (headings && headings.length > 0) {
            for (const heading of headings) {
                headingsRef.current.push(heading);
            }
            setOutline(buildOutline(headingsRef.current));
        }

        if (result.chunks && result.chunks.length > 0) {
            for (const chunk of result.chunks) {
                allChunksRef.current.push(chunk);
            }
        }
    };

    /**
     * 把新一批 HTML 分片加入渲染队列，并驱动渐进挂载
     */
    const enqueueChunks = (chunks: string[], token: number) => {
        if (chunks.length === 0) return;
        const queue = queueRef.current;
        for (const chunk of chunks) {
            queue.items.push(chunk);
        }
        pumpRender(token);
    };

    /**
     * 渐进挂载：每帧只插入时间预算内的分片，保证界面不冻结
     * 队列由分段解析持续喂入，因此首屏内容可以尽早出现
     */
    const pumpRender = (token: number) => {
        if (rafRef.current !== null) return; // 已有渲染循环在运行

        const step = () => {
            if (token !== renderTokenRef.current) return; // 已切换到其他文件，丢弃本次渲染
            const container = previewContainerRef.current;
            const queue = queueRef.current;
            if (!container) {
                rafRef.current = null;
                return;
            }

            const start = performance.now();
            // do...while 保证至少插入一个分片，避免单个超大分片造成空转
            do {
                container.insertAdjacentHTML('beforeend', queue.items[queue.index++]);
                mountedCountRef.current++;
            } while (queue.index < queue.items.length && performance.now() - start < RENDER_FRAME_BUDGET);

            // 压缩已消费部分，避免队列数组无限增长
            if (queue.index > 512) {
                queue.items = queue.items.slice(queue.index);
                queue.index = 0;
            }

            // 首屏内容出现后取消占位提示（只触发一次重渲染）
            if (!firstPaintRef.current) {
                firstPaintRef.current = true;
                setFirstPaint(true);
            }

            // 可滚动高度一旦足够就立即恢复滚动位置，不必等全部渲染完成
            const pending = pendingScrollTopRef.current;
            if (pending !== null) {
                const maxScroll = Math.max(container.scrollHeight - container.clientHeight, 0);
                if (maxScroll >= pending || (parseDoneRef.current && queue.index >= queue.items.length)) {
                    container.scrollTop = Math.min(pending, maxScroll);
                    pendingScrollTopRef.current = null;
                }
            }

            if (queue.index < queue.items.length) {
                rafRef.current = requestAnimationFrame(step);
                return;
            }

            rafRef.current = null;
            if (parseDoneRef.current) {
                setStage('done');
            }
        };

        rafRef.current = requestAnimationFrame(step);
    };

    /**
     * 解析并渲染 Markdown 内容
     * 超大文档按段解析：首段更小，解析完立即挂载，后续段落边解析边追加，
     * 避免"等整个文件解析完才出现内容"的长时间空白
     */
    const parseAndRender = async (text: string, path: string) => {
        const token = ++renderTokenRef.current;
        const lite = text.length > LARGE_FILE_THRESHOLD;
        isLargeRef.current = lite;
        setLiteMode(lite);
        setStage('parsing');
        setParseDone(0);
        setParseTotal(0);
        setFirstPaint(false);
        setEmptyDoc(false);

        const container = previewContainerRef.current;
        if (container) {
            container.innerHTML = '';
        }
        queueRef.current = { items: [], index: 0 };
        allChunksRef.current = [];
        mountedCountRef.current = 0;
        headingsRef.current = [];
        firstPaintRef.current = false;
        parseDoneRef.current = false;
        setOutline([]);

        try {
            if (text.length <= LARGE_FILE_THRESHOLD) {
                // 小文件一次解析即可
                const result = await parseMarkdownRemote(text, path, lite);
                if (token !== renderTokenRef.current) return;

                applyResult(result);
                parseDoneRef.current = true;
                setParseTotal(1);
                setParseDone(1);

                const chunks = result.chunks || [];
                if (chunks.length === 0) {
                    // 空文件或纯空白内容没有任何分片，渐进渲染不会被启动，
                    // 必须在这里直接收尾，否则会一直停留在“正在解析”状态
                    setEmptyDoc(true);
                    setStage('done');
                    return;
                }
                enqueueChunks(chunks, token);
                return;
            }

            // 大文件分段解析：首段较小以尽快出内容，后续段落并发解析
            const segments = splitMarkdownSegments(text, FIRST_SEGMENT_SIZE, SEGMENT_SIZE);
            setParseTotal(segments.length);

            const results: (MarkdownBlocksResult | null)[] = new Array(segments.length).fill(null);
            let nextIndex = 0;
            let flushIndex = 0;

            const runParser = async () => {
                for (;;) {
                    if (token !== renderTokenRef.current) return;
                    const index = nextIndex++;
                    if (index >= segments.length) return;

                    // 各段使用不同前缀，保证标题锚点 ID 不冲突
                    const result = await parseMarkdownRemote(segments[index], path, true, `s${index}_`);
                    if (token !== renderTokenRef.current) return;
                    results[index] = result;

                    // 按段落顺序追加，保证正文顺序正确
                    while (flushIndex < segments.length && results[flushIndex]) {
                        const current = results[flushIndex] as MarkdownBlocksResult;
                        applyResult(current);
                        enqueueChunks(current.chunks || [], token);
                        flushIndex++;
                        setParseDone(flushIndex);
                    }
                }
            };

            await Promise.all(Array.from({ length: PARSE_CONCURRENCY }, runParser));
            if (token !== renderTokenRef.current) return;

            parseDoneRef.current = true;
            if (queueRef.current.index >= queueRef.current.items.length) {
                if (allChunksRef.current.length === 0) {
                    setEmptyDoc(true);
                }
                setStage('done');
            }
        } catch (err) {
            if (token !== renderTokenRef.current) return;
            console.error('解析 Markdown 失败:', err);
            setError('解析 Markdown 内容失败');
            setStage('done');
        }
    };

    // 视图模式变化：中断未完成的渐进渲染；切回预览时重建或重新解析内容
    useEffect(() => {
        viewModeRef.current = viewMode;

        if (viewMode === 'source') {
            if (rafRef.current !== null) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = null;
            }
            return;
        }

        // 从编辑模式切回预览：DOM 已被卸载，需要重新挂载
        const container = previewContainerRef.current;
        if (!container || container.childNodes.length > 0) return;

        if (dirtyRef.current) {
            dirtyRef.current = false;
            void parseAndRender(contentRef.current, filePath);
            return;
        }

        if (allChunksRef.current.length > 0) {
            const token = renderTokenRef.current;
            queueRef.current = { items: [...allChunksRef.current], index: 0 };
            firstPaintRef.current = false;
            setFirstPaint(false);
            setStage('parsing');
            pumpRender(token);
        }
    }, [viewMode, filePath]);



    // ============================== File Loading ==============================
    // 加载 Markdown 文件内容并触发解析渲染
    useEffect(() => {
        let cancelled = false;

        const loadMarkdownFile = async () => {
            try {
                // 外部已改写文件内容，取消尚未落盘的自动保存，避免用旧内容覆盖
                if (saveTimeoutRef.current) {
                    clearTimeout(saveTimeoutRef.current);
                    saveTimeoutRef.current = null;
                }
                setLoading(true);
                setError(null);
                setOutline([]);
                setCollapsedIds(new Set());
                setOutlineFilter('');
                setShowOutlineFilter(false);
                setActiveHeadingId(null);
                setFirstPaint(false);
                setEmptyDoc(false);
                setStage('reading');
                allChunksRef.current = [];
                queueRef.current = { items: [], index: 0 };
                headingsRef.current = [];
                dirtyRef.current = false;
                firstPaintRef.current = false;
                parseDoneRef.current = false;
                renderTokenRef.current++; // 作废上一个文件的解析/渲染任务

                let fileContent: string;
                if (window.electronAPI) {
                    // Electron 环境下读取文件
                    fileContent = await window.electronAPI.readFile(filePath);
                    lastSavedContentRef.current = fileContent;
                } else {
                    // 浏览器环境下的模拟（实际使用中需要适配）
                    const response = await fetch(filePath);
                    if (response.ok) {
                        fileContent = await response.text();
                        lastSavedContentRef.current = fileContent;
                    } else {
                        throw new Error(`无法加载文件: ${response.statusText}`);
                    }
                }

                if (cancelled) return;

                contentRef.current = fileContent;
                dirtyRef.current = false;
                setContent(fileContent);

                // 计算渲染完成后需要恢复的滚动位置
                const key = `${STORAGE_KEYS.MARKDOWN_SCROLL_POSITION}_${filePath}`;
                const savedScrollTop = storage.get<number>(key, 0);
                pendingScrollTopRef.current = initialLine && initialLine > 0
                    ? (initialLine - 1) * 24 // 预览模式无行号，按估算行高换算
                    : (savedScrollTop > 0 ? savedScrollTop : null);

                void parseAndRender(fileContent, filePath);
            } catch (err) {
                console.error('加载 Markdown 文件失败:', err);
                if (!cancelled) {
                    setError(err instanceof Error ? err.message : '加载文件失败');
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        };

        loadMarkdownFile();

        return () => {
            cancelled = true;
        };
    }, [filePath, reloadToken]);

    // 其他入口（如文件树右键「格式化」）改写了当前文件时，重新读取并渲染
    useEffect(() => {
        const handleContentChanged = (event: Event) => {
            const detail = (event as CustomEvent<string>).detail;
            if (!detail || detail === filePath) {
                setReloadToken(token => token + 1);
            }
        };

        window.addEventListener('xt-file-content-changed', handleContentChanged);

        return () => {
            window.removeEventListener('xt-file-content-changed', handleContentChanged);
        };
    }, [filePath]);

    // ============================== Auto Save ==============================
    // 自动保存功能
    const saveFile = async (text: string) => {
        if (window.electronAPI && text !== lastSavedContentRef.current) {
            try {
                await window.electronAPI.writeFile(filePath, text);
                lastSavedContentRef.current = text;
                // message.success('文件已自动保存');
            } catch (err) {
                console.error('保存文件失败:', err);
                message.error('文件保存失败');
            }
        }
    };

    // 处理编辑器内容变化：防抖 1.5 秒后自动保存
    // 小文件顺带刷新预览；大文件留到切回预览模式时再解析，避免每次停顿都全量重解析
    const handleEditorChange = (value: string) => {
        contentRef.current = value;
        dirtyRef.current = true;

        if (saveTimeoutRef.current) {
            clearTimeout(saveTimeoutRef.current);
        }
        saveTimeoutRef.current = setTimeout(() => {
            saveFile(value);
            // 仅在改动尚未被渲染时重解析，避免与切回预览时那次解析重复执行
            if (viewModeRef.current === 'rendered' && !isLargeRef.current && dirtyRef.current) {
                dirtyRef.current = false;
                void parseAndRender(value, filePath);
            }
        }, 1500);
    };

    // ============================== Copy Markdown ==============================
    // 复制当前 Markdown 原文：使用 contentRef 而非 content，
    // 因为编辑模式下 content state 不会随输入实时更新
    const handleCopyMarkdown = async () => {
        const text = contentRef.current;
        if (!text) {
            message.info('当前文件没有可复制的内容');
            return;
        }

        try {
            await navigator.clipboard.writeText(text);
            message.success('已复制 Markdown 纯文本');
        } catch (err) {
            console.error('复制 Markdown 失败:', err);
            // 剪贴板 API 不可用时的兜底方案
            const textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            try {
                if (document.execCommand('copy')) {
                    message.success('已复制 Markdown 纯文本');
                } else {
                    message.error('复制失败');
                }
            } catch (fallbackError) {
                console.error('复制 Markdown 失败:', fallbackError);
                message.error('复制失败');
            } finally {
                document.body.removeChild(textarea);
            }
        }
    };

    // ============================== Scroll Position ==============================
    // 监听滚动，节流后防抖保存滚动位置（替代固定间隔轮询，避免无意义的同步写入）
    useEffect(() => {
        if (viewMode !== 'rendered') return;
        const container = previewContainerRef.current;
        if (!container) return;

        let ticking = false;
        let writeTimer: NodeJS.Timeout | null = null;
        // 使用文件路径作为键的一部分，确保不同文件有不同的滚动位置
        const key = `${STORAGE_KEYS.MARKDOWN_SCROLL_POSITION}_${filePath}`;

        const onScroll = () => {
            if (ticking) return;
            ticking = true;
            requestAnimationFrame(() => {
                ticking = false;
                const scrollTop = container.scrollTop;
                if (writeTimer) clearTimeout(writeTimer);
                writeTimer = setTimeout(() => storage.set(key, scrollTop), 800);
            });
        };

        container.addEventListener('scroll', onScroll, { passive: true });

        return () => {
            container.removeEventListener('scroll', onScroll);
            if (writeTimer) clearTimeout(writeTimer);
        };
    }, [viewMode, filePath, firstPaint]);

    // 原文模式下跳转到指定行
    useEffect(() => {
        if (loading || error || viewMode !== 'source') return;
        if (!initialLine || initialLine <= 0) return;

        // 延迟跳转，确保 CodeMirror 已经完成渲染
        const timer = setTimeout(() => {
            if (!editorRef.current) return;
            const view = editorRef.current.view;
            const doc = view.state.doc;

            if (initialLine <= doc.lines) {
                const targetPos = doc.line(initialLine).from;
                view.dispatch({
                    selection: { anchor: targetPos },
                    effects: [
                        EditorView.scrollIntoView(targetPos, { y: 'start' })
                    ]
                });
            }
        }, 200);

        return () => clearTimeout(timer);
    }, [loading, viewMode, error, filePath, initialLine]);

    // 组件卸载时清理定时器与未完成的渐进渲染
    useEffect(() => {
        return () => {
            if (saveTimeoutRef.current) {
                clearTimeout(saveTimeoutRef.current);
            }
            if (rafRef.current !== null) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = null;
            }
            releaseOutlineAutoScrollRef.current?.();
        };
    }, []);

    // ============================== Link Handling ==============================
    // 处理链接点击
    const handleLinkClick = (event: React.MouseEvent<HTMLDivElement>) => {
        // 阻止默认行为
        event.preventDefault();

        // 查找点击目标或其祖先元素中的 a 标签
        const target = event.target as HTMLElement;
        let anchorElement: HTMLAnchorElement | null = null;

        if (target.tagName === 'A') {
            anchorElement = target as HTMLAnchorElement;
        } else {
            // 向上查找最近的 a 标签祖先元素
            anchorElement = target.closest('a');
        }

        // 如果找到了 a 标签，则处理链接点击
        if (anchorElement) {
            const href = anchorElement.href;

            try {
                // 检查链接类型
                const url = new URL(href);
                const isExternal = url.protocol !== 'file:' && url.protocol !== 'http:' && url.protocol !== 'https:';
                const isHttp = url.protocol === 'http:' || url.protocol === 'https:';
                const isMailto = url.protocol === 'mailto:';
                const isAnchor = href.includes('#') && url.pathname === window.location.pathname;

                if (isAnchor) {
                    // 锚点链接 - 页面内跳转
                    const elementId = href.split('#')[1];
                    const element = document.getElementById(elementId);
                    if (element) {
                        element.scrollIntoView({
                            behavior: 'smooth',
                            block: 'start'
                        });
                    }
                } else if (isHttp || isMailto || isExternal) {
                    // 外部链接 - 在系统默认应用中打开
                    if (window.electronAPI) {
                        window.electronAPI.openExternal(href);
                    } else {
                        window.open(href, '_blank');
                    }
                } else {
                    // 相对链接或文件链接
                    if (window.electronAPI) {
                        window.electronAPI.openExternal(href);
                    } else {
                        window.open(href, '_blank');
                    }
                }
            } catch (error) {
                // 如果 URL 解析失败，直接使用默认方式打开
                if (window.electronAPI) {
                    window.electronAPI.openExternal(href);
                } else {
                    window.open(href, '_blank');
                }
            }
        }
    };

    // ============================== Outline Handling ==============================
    // 点击大纲触发页面跳转时，内容滚动会连续更新高亮标题，
    // 此时需要冻结大纲列表的自动滚动，避免大纲跟着跳动的页面滚动
    const suppressOutlineAutoScroll = () => {
        releaseOutlineAutoScrollRef.current?.();

        outlineAutoScrollRef.current = true;
        const container = previewContainerRef.current;
        const isSourceMode = viewMode === 'source';
        let idleTimer: NodeJS.Timeout | null = null;
        let maxTimer: NodeJS.Timeout | null = null;

        const release = () => {
            if (idleTimer) {
                clearTimeout(idleTimer);
                idleTimer = null;
            }
            if (maxTimer) {
                clearTimeout(maxTimer);
                maxTimer = null;
            }
            container?.removeEventListener('scroll', onScroll);
            outlineAutoScrollRef.current = false;
            releaseOutlineAutoScrollRef.current = null;
        };

        const onScroll = () => {
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(release, 150);
        };

        // 预览模式等待平滑滚动停止后恢复；原文模式没有容器滚动事件，用短定时兜底
        maxTimer = setTimeout(release, isSourceMode ? 600 : 2000);
        if (!isSourceMode) {
            container?.addEventListener('scroll', onScroll, { passive: true });
        }
        releaseOutlineAutoScrollRef.current = release;
    };

    // 处理大纲点击
    const handleOutlineClick = (item: OutlineItem) => {
        console.log(`跳转到大纲项: ${item.title}, 视图模式: ${viewMode}`);
        suppressOutlineAutoScroll();
        setActiveHeadingId(item.id);

        // 增加延迟确保 DOM 已经完全渲染
        setTimeout(() => {
            // 预览模式下的跳转逻辑
            if (viewMode === 'rendered') {
                const element = document.getElementById(item.id);
                if (element) {
                    console.log('element', [element]);
                    element.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    // 添加临时高亮效果
                    element.classList.add('outline-highlight-animation');
                    setTimeout(() => {
                        element.classList.remove('outline-highlight-animation');
                    }, 1500);
                } else {
                    console.warn(`未找到预览元素: #${item.id}`);
                }
                return;
            }

            // 原文模式下使用 CodeMirror 6 API 进行跳转和高亮
            if (viewMode === 'source' && editorRef.current) {
                try {
                    // 获取 CodeMirror 实例
                    const editor = editorRef.current;
                    const view = editor.view;
                    const doc = view.state.doc;

                    // 逐行查找标题文本
                    let targetLine = -1;
                    for (let line = 0; line < doc.lines; line++) {
                        const lineText = doc.line(line + 1).text;
                        // 检查是否是标题行，并且文本内容匹配
                        if ((lineText.startsWith('#') || lineText.startsWith('##') || lineText.startsWith('###') ||
                            lineText.startsWith('####') || lineText.startsWith('#####') || lineText.startsWith('######')) &&
                            lineText.replace(/^#+\s*/, '').trim() === item.title.trim()) {
                            targetLine = line;
                            break;
                        }
                    }

                    if (targetLine >= 0) {
                        // 计算目标位置
                        const lineObj = doc.line(targetLine + 1);
                        const targetPos = lineObj.from;

                        // 应用滚动到目标位置
                        view.dispatch({
                            selection: { anchor: targetPos },
                            effects: [
                                EditorView.scrollIntoView(targetPos, { y: 'start' })
                            ]
                        });

                        // 优化高亮实现，使用更精确的DOM选择方式
                        setTimeout(() => {
                            try {
                                // 使用位置信息查找对应的DOM元素，更准确可靠
                                const rect = view.coordsAtPos(targetPos);
                                if (rect) {
                                    // 找到对应行的DOM元素
                                    const lineWidget = document.elementFromPoint(rect.left + 5, rect.top + 5);
                                    if (lineWidget) {
                                        // 向上查找包含整个行的父元素
                                        let lineElement = lineWidget;
                                        while (lineElement && !lineElement.classList.contains('cm-line') && lineElement !== view.dom) {
                                            lineElement = lineElement.parentElement!;
                                        }

                                        if (lineElement && lineElement.classList.contains('cm-line')) {
                                            const element = lineElement as HTMLElement;
                                            // 应用高亮样式
                                            element.classList.add('outline-highlight-animation');

                                            // 1.5秒后移除高亮
                                            setTimeout(() => {
                                                if (element.isConnected) { // 确保元素仍然在DOM中
                                                    element.classList.remove('outline-highlight-animation');
                                                }
                                            }, 1500);
                                        }
                                    }
                                }
                            } catch (error) {
                                console.warn('高亮应用失败:', error);
                            }
                        }, 200); // 增加延迟时间，确保滚动和渲染完成后再添加高亮
                    } else {
                        console.warn(`未找到匹配的标题行: ${item.title}`);
                    }
                } catch (error) {
                    console.error('CodeMirror 跳转失败:', error);
                }
            }
        }, 300);
    };

    // ============================== Outline Tree ==============================
    // 父级关系与可折叠节点，供折叠/展开、滚动定位使用
    const { parentIdMap, expandableIds } = useMemo(() => {
        const parents = new Map<string, string>();
        const expandables = new Set<string>();
        const walk = (items: OutlineItem[], parent?: string) => {
            for (const item of items) {
                if (parent) parents.set(item.id, parent);
                if (item.children && item.children.length > 0) {
                    expandables.add(item.id);
                    walk(item.children, item.id);
                }
            }
        };
        walk(outline);
        return { parentIdMap: parents, expandableIds: expandables };
    }, [outline]);

    const outlineKeyword = outlineFilter.trim().toLowerCase();

    // 筛选时命中的节点集合（包含命中项的祖先，保证层级路径可见）
    const matchingOutlineIds = useMemo(() => {
        if (!outlineKeyword) return null;
        const matched = new Set<string>();
        const walk = (items: OutlineItem[]): boolean => {
            let any = false;
            for (const item of items) {
                const childMatched = walk(item.children || []);
                const selfMatched = item.title.toLowerCase().includes(outlineKeyword);
                if (selfMatched || childMatched) {
                    matched.add(item.id);
                    any = true;
                }
            }
            return any;
        };
        walk(outline);
        return matched;
    }, [outline, outlineKeyword]);

    // 根据折叠状态与筛选条件生成可见的扁平行
    const outlineRows = useMemo<OutlineRow[]>(() => {
        const rows: OutlineRow[] = [];
        const walk = (items: OutlineItem[], depth: number) => {
            for (const item of items) {
                const hasChildren = item.children && item.children.length > 0;
                if (matchingOutlineIds) {
                    if (!matchingOutlineIds.has(item.id)) continue;
                    rows.push({
                        item,
                        depth,
                        hasChildren,
                        collapsed: false,
                        matched: item.title.toLowerCase().includes(outlineKeyword)
                    });
                    if (hasChildren) walk(item.children, depth + 1);
                } else {
                    const collapsed = hasChildren && collapsedIds.has(item.id);
                    rows.push({ item, depth, hasChildren, collapsed, matched: false });
                    if (hasChildren && !collapsed) walk(item.children, depth + 1);
                }
            }
        };
        walk(outline, 0);
        return rows;
    }, [outline, collapsedIds, matchingOutlineIds, outlineKeyword]);

    const visibleCollapsedIds = useMemo(
        () => collectVisibleCollapsedIds(outline, collapsedIds),
        [outline, collapsedIds]
    );
    const allOutlineExpanded = visibleCollapsedIds.length === 0;

    const toggleOutlineItem = (id: string) => {
        setCollapsedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) {
                next.delete(id);
            } else {
                next.add(id);
            }
            return next;
        });
    };

    // 单个展开按钮：每次展开一层；已全部展开时点击则全部折叠，循环切换
    const toggleOutlineExpandLevel = () => {
        if (allOutlineExpanded) {
            setCollapsedIds(new Set(expandableIds));
            return;
        }
        setCollapsedIds(prev => {
            const next = new Set(prev);
            for (const id of visibleCollapsedIds) {
                next.delete(id);
            }
            return next;
        });
    };

    const toggleFollowScroll = () => {
        setFollowScroll(prev => {
            const next = !prev;
            storage.set(STORAGE_KEYS.MARKDOWN_OUTLINE_FOLLOW_SCROLL, next);
            return next;
        });
    };

    // 切换筛选输入框显示：收起时清空关键词，避免隐藏条件下仍过滤大纲
    const toggleOutlineFilter = () => {
        if (showOutlineFilter) {
            setShowOutlineFilter(false);
            setOutlineFilter('');
        } else {
            setShowOutlineFilter(true);
        }
    };

    // 滚动锁定：内容滚动时计算视口顶部的标题并高亮对应大纲项
    useEffect(() => {
        if (viewMode !== 'rendered' || !followScroll) return;
        const container = previewContainerRef.current;
        if (!container) return;

        let rafId: number | null = null;

        const updateActiveHeading = () => {
            rafId = null;
            const headings = container.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]');
            if (headings.length === 0) return;

            const threshold = container.getBoundingClientRect().top + 96;
            let currentId: string | null = null;
            for (const heading of headings) {
                if (heading.getBoundingClientRect().top <= threshold) {
                    currentId = heading.id;
                } else {
                    break;
                }
            }
            if (!currentId) {
                currentId = headings[0].id;
            } else if (container.scrollTop + container.clientHeight >= container.scrollHeight - 2) {
                // 滚到底部时，最后一个标题可能还没越过阈值，直接高亮最后一个
                currentId = headings[headings.length - 1].id;
            }

            const nextId = currentId;
            setActiveHeadingId(prev => (prev === nextId ? prev : nextId));
        };

        const handleScroll = () => {
            if (rafId === null) {
                rafId = requestAnimationFrame(updateActiveHeading);
            }
        };

        // 等下一帧再计算，确保新挂载的分片已经插入 DOM
        rafId = requestAnimationFrame(updateActiveHeading);
        container.addEventListener('scroll', handleScroll, { passive: true });
        return () => {
            container.removeEventListener('scroll', handleScroll);
            if (rafId !== null) cancelAnimationFrame(rafId);
        };
    }, [viewMode, followScroll, outline, parseDone, firstPaint, loading]);

    // 滚动锁定开启时，自动展开当前高亮项的祖先，避免高亮被折叠隐藏
    useEffect(() => {
        if (!followScroll || !activeHeadingId) return;
        setCollapsedIds(prev => {
            let next: Set<string> | null = null;
            let parent = parentIdMap.get(activeHeadingId);
            while (parent) {
                if (prev.has(parent)) {
                    if (!next) next = new Set(prev);
                    next.delete(parent);
                }
                parent = parentIdMap.get(parent);
            }
            return next ?? prev;
        });
    }, [activeHeadingId, followScroll, parentIdMap]);

    // 侧栏大纲自动滚动，让当前高亮项始终可见
    useEffect(() => {
        if (!followScroll || !activeHeadingId) return;
        if (outlineAutoScrollRef.current) return; // 点击跳转期间保持大纲静止
        const list = outlineListRef.current;
        if (!list) return;
        const activeEl = list.querySelector<HTMLElement>(`[data-outline-id="${CSS.escape(activeHeadingId)}"]`);
        if (!activeEl) return;

        const listRect = list.getBoundingClientRect();
        const itemRect = activeEl.getBoundingClientRect();
        const padding = 8;
        if (itemRect.top < listRect.top) {
            list.scrollTop -= listRect.top - itemRect.top + padding;
        } else if (itemRect.bottom > listRect.bottom) {
            list.scrollTop += itemRect.bottom - listRect.bottom + padding;
        }
    }, [activeHeadingId, followScroll, outlineRows, collapsedIds, outlineKeyword]);

    // 渲染标题，并将筛选关键词高亮
    const renderOutlineTitle = (title: string, matched: boolean) => {
        if (!matched || !outlineKeyword) return title;
        const escaped = outlineFilter.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const parts = title.split(new RegExp(`(${escaped})`, 'ig'));
        return parts.map((part, index) =>
            index % 2 === 1 ? (
                <mark key={index} className="markdown-outline-match">{part}</mark>
            ) : (
                part
            )
        );
    };

    // ============================== Context Menu ==============================
    const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
        event.preventDefault();
        
        const target = event.target as HTMLElement;
        let element: HTMLElement | null = target;

        // console.log('target:', target);
        
        const blockElements = ['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE', 'TD', 'TH'];
        
        while (element && !element.classList.contains('markdown-content')) {
            if (blockElements.includes(element.tagName)) {
                break;
            }
            element = element.parentElement;
        }
        
        if (element && !element.classList.contains('markdown-content')) {
            element.classList.add('context-menu-highlight');
            // console.log('element:', element);
        }
    };

    const handleEdit = () => {
        const highlightedElement = document.querySelector('.context-menu-highlight');
        if (highlightedElement) {
            const text = highlightedElement.textContent || '';
            
            if (text) {
                showSource();
                
                setTimeout(() => {
                    if (editorRef.current) {
                        const editor = editorRef.current;
                        const view = editor.view;
                        const doc = view.state.doc;
                        
                        let targetLine = -1;
                        const searchLines = text.split('\n').slice(0, 5);
                        
                        for (let line = 0; line < doc.lines; line++) {
                            const lineText = doc.line(line + 1).text;
                            for (const searchLine of searchLines) {
                                if (searchLine.trim() && lineText.includes(searchLine.trim())) {
                                    targetLine = line;
                                    break;
                                }
                            }
                            if (targetLine >= 0) break;
                        }
                        
                        if (targetLine >= 0) {
                            const lineObj = doc.line(targetLine + 1);
                            const targetPos = lineObj.from;
                            
                            view.dispatch({
                                selection: { anchor: targetPos },
                                effects: [
                                    EditorView.scrollIntoView(targetPos, { y: 'center' })
                                ]
                            });
                        }
                    }
                }, 100);
            }
            
            highlightedElement.classList.remove('context-menu-highlight');
        }
    };

    const handleMenuOpenChange = (open: boolean) => {
        if (!open) {
            const highlightedElement = document.querySelector('.context-menu-highlight');
            if (highlightedElement) {
                highlightedElement.classList.remove('context-menu-highlight');
            }
        }
    };

    const contextMenuItems: MenuProps['items'] = [
        {
            key: 'edit',
            label: '编辑',
            icon: <EditOutlined />,
            onClick: handleEdit,
        },
    ];

    // ============================== Placeholder ==============================
    // 首屏内容出现前显示解析进度，避免长时间空白且无反馈
    const showPlaceholder = !firstPaint && stage !== 'done';
    // 解析已结束但没有任何内容（空文件/纯空白）：显示空状态而不是一直转圈
    const showEmptyState = !showPlaceholder && emptyDoc;
    const placeholderText = stage === 'reading'
        ? '正在读取文件…'
        : parseTotal > 1
            ? `正在解析第 ${Math.min(parseDone + 1, parseTotal)}/${parseTotal} 段…`
            : '正在解析…';

    // ============================== Loading & Error States ==============================
    if (loading) {
        return (
            <Center>
                <Space direction="vertical" align="center" size="middle">
                    <Spin />
                    <span style={{ fontSize: 13, color: 'var(--xt-text-tertiary)' }}>正在读取文件…</span>
                </Space>
            </Center>
        );
    }

    if (error) {
        return (
            <Center>
                <Empty
                    description={error}
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                />
            </Center>
        );
    }

    // ============================== Main Render ==============================
    return (
        <Flex vertical={true} style={{ height: '100%', background: 'var(--xt-bg-container)' }}>
            {/* 工具栏 */}
            <div style={{
                padding: '8px 16px',
                borderBottom: '1px solid var(--xt-border-light)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: 'var(--xt-bg-subtle)'
            }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8,flex: '1',marginRight: 16 }}>
                    <FileTextOutlined />
                    <EditableFilePath path={filePath} onRename={setCurrentFile} />
                </div>

                <Space size="large">
                    {stage === 'parsing' && (
                        <span style={{ fontSize: 12, color: 'var(--xt-text-tertiary)' }}>
                            {parseTotal > 1 ? `解析中 ${parseDone}/${parseTotal} 段` : '解析中…'}
                        </span>
                    )}

                    {stage === 'done' && liteMode && (
                        <Tooltip title="大文件精简模式：为保证流畅度，暂不渲染代码高亮、代码行号与 Mermaid 图表">
                            <Tag color="orange" style={{ marginInlineEnd: 0 }}>精简模式</Tag>
                        </Tooltip>
                    )}

                    {viewMode === 'rendered' && (
                        <>
                            <PageSearch cssSelector={'.markdown-content'} />
                            <Speaker cssSelector={'.markdown-content'} />
                        </>
                    )}

                    {viewMode === 'source' && editorView && (
                        <EditorSearch editorView={editorView} />
                    )}

                    <FontSizeAdjuster />

                    <Tooltip title="复制 Markdown 纯文本">
                        <Button
                            icon={<CopyOutlined />}
                            size="small"
                            onClick={handleCopyMarkdown}
                        />
                    </Tooltip>

                    {/* 视图模式切换按钮 */}
                    <Button.Group>
                        <Button
                            type={viewMode === 'rendered' ? 'primary' : 'default'}
                            icon={<EyeOutlined />}
                            onClick={showRendered}
                            size="small"
                            title="预览模式 (Ctrl+E / Cmd+E)"
                        >
                            预览
                        </Button>
                        <Button
                            type={viewMode === 'source' ? 'primary' : 'default'}
                            icon={<CodeOutlined />}
                            onClick={showSource}
                            size="small"
                            title="编辑模式 (Ctrl+E / Cmd+E)"
                        >
                            编辑
                        </Button>
                    </Button.Group>
                </Space>
            </div>

            <Container style={{ flex: '1' }}>
                <Splitter
                    style={{ height: '100%' }}
                    onResize={(sizes) => {
                        storage.set(STORAGE_KEYS.MARKDOWN_SIDEBAR_WIDTH, sizes[0]);
                        setSidebarWidth(sizes[0]);
                    }}
                >
                    <Splitter.Panel
                        size={sidebarWidth}
                        min={'10%'}
                        max={'50%'}
                        style={{ background: 'var(--xt-bg-container)', overflow: 'hidden' }}
                        collapsible
                    >
                        <div className="markdown-outline-panel">
                            {/* 大纲工具条：筛选 / 逐层展开与全部折叠 / 滚动锁定 */}
                            <div className={`markdown-outline-toolbar${showOutlineFilter ? ' searching' : ''}`}>
                                {showOutlineFilter && (
                                    <Input
                                        size="small"
                                        allowClear
                                        autoFocus
                                        prefix={<SearchOutlined />}
                                        placeholder="筛选大纲标题"
                                        aria-label="筛选大纲标题"
                                        className="markdown-outline-filter-input"
                                        value={outlineFilter}
                                        onChange={(event) => setOutlineFilter(event.target.value)}
                                    />
                                )}
                                <div className="markdown-outline-actions">
                                    <Tooltip title={showOutlineFilter ? '收起筛选' : '筛选大纲标题'}>
                                        <Button
                                            size="small"
                                            type={showOutlineFilter ? 'primary' : 'text'}
                                            icon={<SearchOutlined />}
                                            aria-pressed={showOutlineFilter}
                                            onClick={toggleOutlineFilter}
                                        />
                                    </Tooltip>
                                    <Tooltip title={allOutlineExpanded ? '全部折叠' : '展开一层'}>
                                        <Button
                                            size="small"
                                            type="text"
                                            icon={allOutlineExpanded ? <NodeCollapseOutlined /> : <NodeExpandOutlined />}
                                            disabled={!!outlineKeyword || expandableIds.size === 0}
                                            onClick={toggleOutlineExpandLevel}
                                        />
                                    </Tooltip>
                                    <Tooltip
                                        title={followScroll
                                            ? '滚动锁定已开启：内容滚动时高亮并定位当前标题'
                                            : '滚动锁定已关闭：点击开启后内容滚动会高亮当前标题'}
                                    >
                                        <Button
                                            size="small"
                                            type={followScroll ? 'primary' : 'text'}
                                            icon={followScroll ? <PushpinFilled /> : <PushpinOutlined />}
                                            aria-pressed={followScroll}
                                            onClick={toggleFollowScroll}
                                        />
                                    </Tooltip>
                                </div>
                            </div>

                            {/* 大纲树列表 */}
                            <div className="markdown-outline-list" ref={outlineListRef}>
                                {outlineRows.length === 0 ? (
                                    <div className="markdown-outline-empty">
                                        {outline.length === 0
                                            ? (stage === 'parsing' ? '正在解析大纲…' : '暂无大纲')
                                            : (outlineKeyword ? '未找到匹配的标题' : '暂无大纲')}
                                    </div>
                                ) : (
                                    <>
                                        {outlineRows.map(row => {
                                            const { item, depth, hasChildren, collapsed, matched } = row;
                                            const isActive = activeHeadingId === item.id;
                                            return (
                                                <div
                                                    key={item.id}
                                                    data-outline-id={item.id}
                                                    className={`markdown-outline-item${isActive ? ' active' : ''}`}
                                                    style={{ paddingLeft: 8 + depth * 14 }}
                                                    title={item.title}
                                                    onClick={() => handleOutlineClick(item)}
                                                >
                                                    {hasChildren && !outlineKeyword ? (
                                                        <button
                                                            type="button"
                                                            className="markdown-outline-caret"
                                                            title={collapsed ? '展开' : '折叠'}
                                                            aria-label={collapsed ? '展开' : '折叠'}
                                                            onClick={(event) => {
                                                                event.stopPropagation();
                                                                toggleOutlineItem(item.id);
                                                            }}
                                                        >
                                                            {collapsed ? <RightOutlined /> : <DownOutlined />}
                                                        </button>
                                                    ) : (
                                                        <span className="markdown-outline-caret-placeholder" />
                                                    )}
                                                    <span className="markdown-outline-title">
                                                        {renderOutlineTitle(item.title, matched)}
                                                    </span>
                                                </div>
                                            );
                                        })}
                                    </>
                                )}
                            </div>
                        </div>
                    </Splitter.Panel>

                    <Splitter.Panel style={{ background: 'var(--xt-bg-container)' }}>
                        <div className={'markdown-container'} style={{ height: '100%' }}>
                            {viewMode === 'rendered' ? (
                                <Dropdown menu={{ items: contextMenuItems }} trigger={['contextMenu']} onOpenChange={handleMenuOpenChange}>
                                    <div style={{ position: 'relative', height: '100%' }}>
                                        {/* 内容由渐进渲染直接写入 DOM：
                                            大文档一次性注入会导致长时间冻结，且 HTML 字符串不宜保存在 state 中 */}
                                        <div
                                            ref={previewContainerRef}
                                            className="markdown-content"
                                            style={{ overflowY: 'auto', height: '100%' }}
                                            onClick={handleLinkClick}
                                            onContextMenu={handleContextMenu}
                                        />

                                        {/* 首屏内容出现前的占位提示，避免长时间空白无反馈 */}
                                        {showPlaceholder && (
                                            <div style={{
                                                position: 'absolute',
                                                top: 0,
                                                left: 0,
                                                right: 0,
                                                bottom: 0,
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                background: 'var(--xt-bg-container)'
                                            }}>
                                                <Space direction="vertical" align="center" size="middle">
                                                    <Spin />
                                                    <span style={{ fontSize: 13, color: 'var(--xt-text-tertiary)' }}>{placeholderText}</span>
                                                </Space>
                                            </div>
                                        )}

                                        {/* 空文档提示：解析完成但没有任何内容 */}
                                        {showEmptyState && (
                                            <div style={{
                                                position: 'absolute',
                                                top: 0,
                                                left: 0,
                                                right: 0,
                                                bottom: 0,
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                pointerEvents: 'none'
                                            }}>
                                                <Empty
                                                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                                                    description="文件内容为空"
                                                />
                                            </div>
                                        )}
                                    </div>
                                 </Dropdown>
                            ) : (
                                <div
                                    className="markdown-source"
                                    style={{ height: '100%' }}
                                >
                                    <CodeMirror
                                        ref={editorRef}
                                        value={content}
                                        height="100%"
                                        theme={isDark ? 'dark' : 'light'}
                                        extensions={[
                                            markdown(),
                                            markdownPaste,
                                            EditorView.updateListener.of((update) => {
                                                if (update.docChanged) {
                                                    handleEditorChange(update.state.doc.toString());
                                                }
                                            }),
                                            EditorView.lineWrapping,
                                            EditorState.readOnly.of(false),
                                            searchHighlightField, // 添加搜索高亮字段
                                            EditorView.theme({
                                                '& .outline-highlight': {
                                                    backgroundColor: 'var(--xt-highlight-bg)',
                                                    transition: 'background-color 1.5s ease-out'
                                                }
                                            })
                                        ]}
                                        onChange={(value) => {
                                            handleEditorChange(value);
                                        }}
                                        onCreateEditor={(view) => {
                                            // 保存编辑器实例
                                            setEditorView(view);
                                        }}
                                    />
                                </div>
                            )}
                        </div>
                    </Splitter.Panel>
                </Splitter>
            </Container>
        </Flex>
    );
};