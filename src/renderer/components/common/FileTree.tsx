import React, { useEffect, useState, useRef } from 'react';
import { message, Tree, Dropdown, type MenuProps, Flex, Space, Button, Input, Tooltip, Empty, Modal } from "antd";
import type { DataNode, TreeProps } from 'antd/es/tree';
import {
    DownOutlined, FileOutlined, FolderOpenOutlined,
    HomeOutlined, FolderAddOutlined, FileAddOutlined,
    ExpandOutlined, CompressOutlined, SearchOutlined,
    AimOutlined, CloseOutlined, InfoCircleOutlined,
    LoadingOutlined, FileTextOutlined
} from '@ant-design/icons';
import * as OpenCC from 'opencc-js';
import { FileNode } from '@shared/types/index';
import { useAppContext } from '../../contexts/AppContext';
import { FileIcon } from './FileIcon';
import { storage } from '../../utils/storage';
import { basename, dirname, getExtension, isTextFile, isVideoFile } from '@shared/utils/fileCommonUtil';
import { normalizeMarkdownLineBreaks } from '@shared/utils/format';
import { highlightText } from '../../utils/highlight';
import { EditableFilePath } from './EditableFilePath';

// 自定义旋转图标组件
const RotatingSwitcherIcon: React.FC<{ expanded: boolean }> = ({ expanded }) => {
    return (
        <DownOutlined 
            style={{
                transition: 'transform 0.3s ease',
                transform: expanded ? 'rotate(0deg)' : 'rotate(-90deg)'
            }} 
        />
    );
};

export const FileTree: React.FC = () => {
    const { currentFolder, currentFile, setCurrentFile } = useAppContext();

    const [fileTree, setFileTree] = useState<FileNode | null>(null);
    const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
    const [expandedKeys, setExpandedKeys] = useState<string[]>([]);
    const [initialLoading, setInitialLoading] = useState(false);
    const [showRootFolder, setShowRootFolder] = useState<boolean>(storage.get('filetree-show-root', false));
    const [searchText, setSearchText] = useState<string>('');
    const [debouncedSearchText, setDebouncedSearchText] = useState<string>('');
    const [showSearchBox, setShowSearchBox] = useState<boolean>(false);
    const [isExpanded, setIsExpanded] = useState<boolean>(false);
    const [dataNodeList, setDataNodeList] = useState<DataNode[]>([]);
    const [searchLoading, setSearchLoading] = useState<boolean>(false);
    const [searchResultCount, setSearchResultCount] = useState<number>(0);
    const [loadedKeys, setLoadedKeys] = useState<string[]>([]);

    // 字幕生成对话框状态
    const [subtitleModalOpen, setSubtitleModalOpen] = useState<boolean>(false);
    const [subtitleCommand, setSubtitleCommand] = useState<string>('');
    const [subtitleTargetFile, setSubtitleTargetFile] = useState<string>('');

    // 使用 ref 来避免闭包陷阱
    const currentFileRef = useRef<string | null>(null);
    currentFileRef.current = currentFile;

    const isTreeDragging = useRef<boolean>(false);

    // 获取平台特定的 Python 命令
    const getPythonCommand = async (): Promise<string> => {
        try {
            const platform = await window.electronAPI.getPlatform();
            if (platform === 'win32') {
                return 'python'; // Windows 通常使用 python
            } else {
                return 'python3'; // macOS 和 Linux 通常使用 python3
            }
        } catch (error) {
            console.error('获取平台信息失败，默认使用 python3:', error);
            return 'python3'; // 默认使用 python3
        }
    };

    const getAllParentPaths = (filePath: string): string[] => {
        const parts = filePath.split(/[\\/]/).filter(part => part !== '');
        const parents: string[] = [];
        let currentPath = '';

        for (let i = 0; i < parts.length - 1; i++) {
            const separator = filePath.includes('\\') ? '\\' : '/';
            currentPath += (i === 0 ? '' : separator) + parts[i];
            if (i === 0 && filePath.startsWith(separator)) {
                currentPath = separator + currentPath;
            }
            parents.push(currentPath);
        }

        return parents;
    };

    // 检查文件是否存在于树节点列表中
    const isFileInNodeList = (filePath: string, nodes: DataNode[]): boolean => {
        for (const node of nodes) {
            if (node.key === filePath) {
                return true;
            }
            if (node.children && node.children.length > 0) {
                if (isFileInNodeList(filePath, node.children)) {
                    return true;
                }
            }
        }
        return false;
    };

    const isMarkdownFile = (filePath: string): boolean => {
        const ext = getExtension(filePath);
        return ext === 'md' || ext === 'markdown';
    };

    const getContextMenuItems = (node: FileNode): MenuProps['items'] => {
        const items: MenuProps['items'] = [];
        items.push({
            key: 'open-inner',
            icon: <FileOutlined />,
            label: '打开',
            onClick: async (e) => {
                e.domEvent.stopPropagation();
                setCurrentFile(node.path);
                setExpandedKeys([node.path]);
            }
        });

        // 添加分隔线
        items.push({
            key: 'divider-0',
            type: 'divider'
        });

        items.push({
            key: 'open',
            icon: <FileOutlined />,
            label: '打开（本机）',
            onClick: async (e) => {
                e.domEvent.stopPropagation();
                try {
                    await window.electronAPI.openFile(node.path);
                    message.success('文件已打开');
                } catch (error) {
                    console.error('打开文件失败:', error);
                    message.error('打开失败');
                }
            }
        });

        items.push({
            key: 'openInFolder',
            icon: <FolderOpenOutlined />,
            label: '打开所在文件夹（本机）',
            onClick: async (e) => {
                e.domEvent.stopPropagation();
                try {
                    await window.electronAPI.showItemInFolder(node.path);
                    message.success('文件夹已打开');
                } catch (error) {
                    console.error('打开文件夹失败:', error);
                    message.error('打开失败');
                }
            }
        });

        // 添加一个分隔线
        items.push({
            key: 'divider-1',
            type: 'divider'
        });

        // 如果是文件夹，添加新建文件和新建文件夹选项
        if (node.isDirectory) {
            items.push({
                key: 'newFile',
                icon: <FileAddOutlined />,
                label: '新建文件',
                onClick: async (e) => {
                    e.domEvent.stopPropagation();
                    try {
                        await handleCreateFile(node.path);
                    } catch (error) {
                        console.error('新建文件失败:', error);
                        message.error('新建失败');
                    }
                }
            });

            items.push({
                key: 'newFolder',
                icon: <FolderAddOutlined />,
                label: '新建文件夹',
                onClick: async (e) => {
                    e.domEvent.stopPropagation();
                    try {
                        await handleCreateFolder(node.path);
                    } catch (error) {
                        console.error('新建文件夹失败:', error);
                        message.error('新建失败');
                    }
                }
            });

            // 添加分隔线
            items.push({
                key: 'divider-2',
                type: 'divider'
            });
        }

        // 添加转码为 UTF-8 功能（仅对文本文件有效）
        if (!node.isDirectory && isTextFile(node.path)) {
            items.push({
                key: 'convert-to-utf8',
                icon: <FileOutlined />,
                label: (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                        <span>转码为 UTF-8</span>
                        <Tooltip title="将非 UTF-8 文本文件转为 UTF-8 编码，并保留原文件">
                            <InfoCircleOutlined style={{ color: 'var(--xt-text-tertiary)', fontSize: '12px', marginLeft: '8px' }} />
                        </Tooltip>
                    </div>
                ),
                onClick: async (e) => {
                    e.domEvent.stopPropagation();
                    try {
                        const success = await window.electronAPI.convertToUtf8(node.path);
                        if (success) {
                            message.success('文件已成功转码为 UTF-8 编码');
                            // 刷新文件树以显示新文件
                            resetTree();
                        } else {
                            message.error('转码失败，请重试');
                        }
                    } catch (error) {
                        console.error('转码文件失败:', error);
                        message.error('转码失败');
                    }
                }
            });

            // 添加分隔线
            items.push({
                key: 'divider-convert-utf8',
                type: 'divider'
            });
        }

        // 添加简体/繁体转码功能（仅对文本文件有效）
        if (!node.isDirectory && isTextFile(node.path)) {
            items.push({
                key: 'convert-to-simplified',
                icon: <FileOutlined />,
                label: (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                        <span>转码为简体</span>
                        <Tooltip title="转为简体中文，并保留原文件">
                            <InfoCircleOutlined style={{ color: 'var(--xt-text-tertiary)', fontSize: '12px', marginLeft: '8px' }} />
                        </Tooltip>
                    </div>
                ),
                onClick: async (e) => {
                    e.domEvent.stopPropagation();
                    try {
                        const content = await window.electronAPI.readFile(node.path);
                        const converter = OpenCC.Converter({ from: 'tw', to: 'cn' });
                        const convertedContent = converter(content);
                        const newPath = node.path.replace(/(\.[^/.]+)$/, '.simplified$1');
                        const success = await window.electronAPI.writeFile(newPath, convertedContent);
                        if (success) {
                            message.success('文件已成功转码为简体中文');
                            resetTree();
                        } else {
                            message.error('转码失败，请重试');
                        }
                    } catch (error) {
                        console.error('转码为简体失败:', error);
                        message.error('转码失败');
                    }
                }
            });

            items.push({
                key: 'convert-to-traditional',
                icon: <FileOutlined />,
                label: (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                        <span>转码为繁体</span>
                        <Tooltip title="转为繁体中文，并保留原文件">
                            <InfoCircleOutlined style={{ color: 'var(--xt-text-tertiary)', fontSize: '12px', marginLeft: '8px' }} />
                        </Tooltip>
                    </div>
                ),
                onClick: async (e) => {
                    e.domEvent.stopPropagation();
                    try {
                        const content = await window.electronAPI.readFile(node.path);
                        const converter = OpenCC.Converter({ from: 'cn', to: 'tw' });
                        const convertedContent = converter(content);
                        const newPath = node.path.replace(/(\.[^/.]+)$/, '.traditional$1');
                        const success = await window.electronAPI.writeFile(newPath, convertedContent);
                        if (success) {
                            message.success('文件已成功转码为繁体中文');
                            resetTree();
                        } else {
                            message.error('转码失败，请重试');
                        }
                    } catch (error) {
                        console.error('转码为繁体失败:', error);
                        message.error('转码失败');
                    }
                }
            });

            // 添加分隔线
            items.push({
                key: 'divider-convert-chinese',
                type: 'divider'
            });
        }

        // Markdown 文件添加换行格式化功能
        if (!node.isDirectory && isMarkdownFile(node.path)) {
            items.push({
                key: 'format-markdown',
                icon: <FileTextOutlined />,
                label: (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                        <span>格式化</span>
                        <Tooltip title="把正文中的一个或多个连续换行统一为一个空行（两个换行）；代码块、表格、frontmatter 原样保留，列表块内部保持紧凑">
                            <InfoCircleOutlined style={{ color: 'var(--xt-text-tertiary)', fontSize: '12px', marginLeft: '8px' }} />
                        </Tooltip>
                    </div>
                ),
                onClick: async (e) => {
                    e.domEvent.stopPropagation();
                    try {
                        const content = await window.electronAPI.readFile(node.path);
                        if (typeof content !== 'string') {
                            message.error('读取文件失败');
                            return;
                        }
                        const formatted = normalizeMarkdownLineBreaks(content);
                        if (formatted === content) {
                            message.info('文件已是规范格式，无需修改');
                            return;
                        }
                        const success = await window.electronAPI.writeFile(node.path, formatted);
                        if (success) {
                            message.success('格式化完成');
                            // 当前文件正在预览时通知其重新读取，避免展示或保存旧内容
                            if (currentFileRef.current === node.path) {
                                window.dispatchEvent(new CustomEvent('xt-file-content-changed', { detail: node.path }));
                            }
                        } else {
                            message.error('格式化失败，请重试');
                        }
                    } catch (error) {
                        console.error('格式化 Markdown 失败:', error);
                        message.error('格式化失败');
                    }
                }
            });

            // 添加分隔线
            items.push({
                key: 'divider-format-markdown',
                type: 'divider'
            });
        }

        // 视频文件添加生成字幕功能
        if (!node.isDirectory && isVideoFile(node.path)) {
            items.push({
                key: 'generate-subtitle',
                icon: <FileTextOutlined />,
                label: '生成字幕',
                onClick: async (e) => {
                    e.domEvent.stopPropagation();
                    const videoPath = node.path;
                    const vttPath = videoPath.replace(/\.[^/.]+$/, '') + '.vtt';
                    const pythonCommand = await getPythonCommand();
                    const defaultCommand = `${pythonCommand} -m whisper "${videoPath}" --output_format vtt --output_dir "${dirname(videoPath)}"`;
                    setSubtitleTargetFile(videoPath);
                    setSubtitleCommand(defaultCommand);
                    setSubtitleModalOpen(true);
                }
            });

            // 添加分隔线
            items.push({
                key: 'divider-subtitle',
                type: 'divider'
            });
        }

        items.push({
            key: 'rename',
            icon: <FileOutlined />,
            label: '重命名',
            disabled: node.path === currentFolder, // 主目录不可重命名
            onClick: async (e) => {
                e.domEvent.stopPropagation();
                try {
                    // 触发文件名的双击编辑功能
                    const escapedPath = node.path.replace(/\\/g, '\\\\');
                    const element = document.querySelector(`[data-file-path="${escapedPath}"]`);
                    if (element) {
                        element.dispatchEvent(new MouseEvent('dblclick', {
                            view: window,
                            bubbles: true,
                            cancelable: true
                        }));
                    }
                } catch (error) {
                    console.error('触发改名失败:', error);
                    message.error('重命名失败');
                }
            }
        });

        // 添加删除菜单项（根目录不可删除）
        items.push({
            key: 'delete',
            icon: <FileOutlined />,
            label: '删除',
            disabled: node.path === currentFolder, // 主目录不可删除
            onClick: async (e) => {
                e.domEvent.stopPropagation();
                try {
                    // 显示删除确认对话框
                    Modal.confirm({
                        title: '确认删除',
                        content: (
                            <div>
                                <p>确定要删除 "{node.name}" 吗？</p>
                                <p style={{ color: 'var(--xt-color-danger)', fontSize: '12px', marginTop: '4px' }}>
                                    此操作会将文件移动到回收站。
                                </p>
                            </div>
                        ),
                        okText: '确认删除',
                        okType: 'danger',
                        cancelText: '取消',
                        onOk: async () => {
                            try {
                                const success = await window.electronAPI.removeFile(node.path);
                                if (success) {
                                    message.success('文件已删除');

                                    // 如果删除的是当前预览的文件，设置当前文件为null
                                    console.log('currentFile:', currentFileRef.current, node.path);
                                    if (currentFileRef.current === node.path) {
                                        setCurrentFile(null);
                                    }

                                    // 刷新文件树
                                    resetTree();
                                    setTimeout(() => {
                                        setExpandedKeys(getAllParentPaths(node.path));
                                    }, 100);
                                } else {
                                    message.error('删除失败，请重试');
                                }
                            } catch (error) {
                                console.error('删除文件失败:', error);
                                message.error('删除失败');
                            }
                        }
                    });
                } catch (error) {
                    console.error('删除操作失败:', error);
                    message.error('删除失败');
                }
            }
        });

        return items;
    };

    const transformToTreeDataNode = (node: FileNode, searchQuery?: string): DataNode => {
        const result: DataNode = {
            title: (
                <Dropdown
                    menu={{ items: getContextMenuItems(node) }}
                    trigger={['contextMenu']}
                >
                    <span
                        className="one-line"
                        title={node.name}
                        draggable={true}
                        onDragStart={(e: React.DragEvent<HTMLSpanElement>) => {
                            // 阻止 Tree 组件的默认拖拽行为
                            // e.stopPropagation();

                            // 调用 Electron API 实现文件拖出
                            e.preventDefault();
                            window.electronAPI.startDrag([node.path]);
                        }}
                        onDragEnter={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            console.log('[外部拖拽onDragEnter] 进入拖拽区域');
                            console.log('拖拽类型:', e.dataTransfer.types);
                            console.log('拖拽数据:', e.dataTransfer);

                            if (isTreeDragging.current) return;

                            if (node.isDirectory) {
                                (e.target as HTMLElement).style.backgroundColor = 'var(--xt-color-primary-bg)';
                            } else {
                                (e.target as HTMLElement).style.borderBottom = '2px dashed var(--xt-color-primary)';
                            }
                        }}
                        onDragLeave={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            console.log('[外部拖拽onDragLeave] 离开拖拽区域');

                            if (isTreeDragging.current) return;

                            if (node.isDirectory) {
                                (e.target as HTMLElement).style.backgroundColor = '';
                            } else {
                                (e.target as HTMLElement).style.borderBottom = '';
                            }
                        }}
                        onDrop={(e) => {

                            if (node.isDirectory) {
                                (e.target as HTMLElement).style.backgroundColor = '';
                            } else {
                                (e.target as HTMLElement).style.borderBottom = '';
                            }

                            handleExternalDrop(e as React.DragEvent<HTMLDivElement>, node.isDirectory ? node.path : dirname(node.path));
                        }}
                        style={{ cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                    >
                        <FileIcon
                            fileName={node.name}
                            isDirectory={node.isDirectory}
                        />
                        {searchQuery ? highlightText(node.name, searchQuery) : <EditableFilePath path={node.path} onRename={setCurrentFile} />}
                    </span>
                </Dropdown>
            ),
            key: node.id,
            isLeaf: !node.isDirectory
        };

        if (node.isDirectory && node.children && node.children.length > 0) {
            result.children = node.children.map(child => transformToTreeDataNode(child, searchQuery));
        }

        return result;
    };

    const onLoadData = async (node: DataNode): Promise<void> => {
        if (node.isLeaf) {
            return;
        }

        try {
            const children = await window.electronAPI.getDirectoryChildren(node.key as string);
            const newChildren = children.map(child => transformToTreeDataNode(child));

            const updateChildrenInNodeList = (nodes: DataNode[]): DataNode[] => {
                return nodes.map(n => {
                    if (n.key === node.key) {
                        return {
                            ...n,
                            children: newChildren
                        };
                    }
                    if (n.children) {
                        return {
                            ...n,
                            children: updateChildrenInNodeList(n.children)
                        };
                    }
                    return n;
                });
            };

            setDataNodeList(prev => updateChildrenInNodeList(prev));
        } catch (error) {
            console.error('加载子节点失败:', error);
            message.error('加载失败，请重试');
        }
    };

    async function loadFileTree() {
        console.log('loadFileTree', currentFolder);
        if (currentFolder) {
            try {
                const startTime = performance.now();
                const tree = await window.electronAPI.getFileTree(currentFolder);
                const endTime = performance.now();
                console.log(`getFileTree 耗时: ${endTime - startTime}ms`);
                setFileTree(tree);
            } catch (error) {
                console.error('加载文件树失败:', error);
                message.error('加载失败，请重试');
            }
        } else {
            console.error('没有当前文件夹:');
        }
    }

    const resetTree = () => {
        console.log('FileTree.resetTree');
        if (currentFolder) {
            if (showRootFolder) {
                const rootFileNode: FileNode = {
                    id: currentFolder,
                    name: basename(currentFolder),
                    path: currentFolder,
                    isDirectory: true,
                    children: []
                };
                const rootDataNode = transformToTreeDataNode(rootFileNode);
                setDataNodeList([rootDataNode]);
            } else {
                setInitialLoading(true);
                window.electronAPI.getDirectoryChildren(currentFolder).then((children) => {
                    setDataNodeList(children.map(child => transformToTreeDataNode(child)));
                    setInitialLoading(false);
                });
            }

            setSelectedKeys([]);
            setExpandedKeys([]);
            setLoadedKeys([]);

            setTimeout(() => {
                handleFocusCurrent();
            }, 100);
        }
    };

    const handleTreeSelect: TreeProps<DataNode>['onSelect'] = async (_, info) => {
        if (info.node && info.node.isLeaf) {
            setCurrentFile(info.node.key as string);
            setSelectedKeys([info.node.key as string]);
        }
    };

    const handleTreeExpand: TreeProps<DataNode>['onExpand'] = async (expandedKeysValue) => {
        setExpandedKeys(expandedKeysValue as string[]);
    };

    const handleLoadedKeys: TreeProps<DataNode>['onLoad'] = (loadedKeysValue) => {
        setLoadedKeys(loadedKeysValue as string[]);
    };

    const handleDragStart: TreeProps<DataNode>['onDragStart'] = (info) => {
        console.log('[Tree拖拽onDragStart] 开始拖拽');
        console.log('拖拽节点:', info.node);
        console.log('拖拽节点key:', info.node.key);
        console.log('事件:', info.event);
        isTreeDragging.current = true;
    };

    const handleDragEnd: TreeProps<DataNode>['onDragEnd'] = (info) => {
        console.log('[Tree拖拽onDragEnd] 拖拽结束');
        console.log('拖拽节点:', info.node);
        console.log('事件:', info.event);
        isTreeDragging.current = false;
    };

    const handleTreeDragEnter: TreeProps<DataNode>['onDragEnter'] = (info) => {
        console.log('[Tree拖拽onDragEnter] 进入节点');
        console.log('目标节点:', info.node);
        console.log('展开的keys:', info.expandedKeys);
    };

    const handleTreeDragOver: TreeProps<DataNode>['onDragOver'] = (info) => {
        console.log('[Tree拖拽onDragOver] 经过节点');
        console.log('目标节点:', info.node);
        console.log('事件:', info.event);
    };

    const handleTreeDragLeave: TreeProps<DataNode>['onDragLeave'] = (info) => {
        console.log('[Tree拖拽onDragLeave] 离开节点');
        console.log('目标节点:', info.node);
        console.log('事件:', info.event);
        console.log('Info:', info);
    };

    const handleDrop: TreeProps<DataNode>['onDrop'] = async (info) => {
        isTreeDragging.current = false;

        const { dragNode, node: dropNode, dropToGap, dragNodesKeys, dropPosition } = info;
        const dragPath = dragNode.key as string;
        const dropPath = dropNode.key as string;

        console.log('[内部拖拽handleDrop] 触发');
        console.log('拖拽节点:', dragNode);
        console.log('目标节点:', dropNode);
        console.log('拖拽节点路径:', dragPath);
        console.log('目标节点路径:', dropPath);
        console.log('是否拖拽到间隙:', dropToGap);
        console.log('目标节点是否是叶子节点:', dropNode.isLeaf);
        console.log('拖拽位置:', dropPosition);
        console.log('所有拖拽节点key:', dragNodesKeys);

        try {
            // 确定目标路径
            let targetPath: string;
            const fileName = dragPath.split(/[\\/]/).pop() || '';

            // 根据 dropNode 是否是叶子节点和 dropToGap 来决定目标路径
            if (dropNode.isLeaf) {
                // 拖拽到文件上
                if (!dropToGap) {
                    // leaf + 非gap：拖拽到文件上，提示不能放到文件里
                    message.error('只能拖拽到文件夹中');
                    return;
                } else {
                    // leaf + gap：拖拽到文件之间的间隙，移动到父文件夹
                    const parentPath = dropPath.split(/[\\/]/).slice(0, -1).join(dropPath.includes('\\') ? '\\' : '/');
                    targetPath = parentPath;
                }
            } else {
                // 拖拽到文件夹上
                if (dropToGap) {
                    // 非leaf + gap：拖拽到文件夹之间的间隙，移动到父文件夹
                    const parentPath = dropPath.split(/[\\/]/).slice(0, -1).join(dropPath.includes('\\') ? '\\' : '/');
                    // 检查是否是根目录（主文件夹）
                    if (dropPath === currentFolder) {
                        message.error('不能移动到主文件夹外');
                        return;
                    }
                    targetPath = parentPath;
                } else {
                    // 非leaf + 非gap：拖拽到文件夹上，移动到该文件夹内
                    targetPath = dropPath;
                }
            }

            // 构建完整的目标路径
            const separator = targetPath.includes('\\') ? '\\' : '/';
            const finalTargetPath = targetPath + (targetPath.endsWith(separator) ? '' : separator) + fileName;

            // 检查是否可以移动（不能移动到自身或其子目录）
            if (dragPath === finalTargetPath || finalTargetPath.startsWith(dragPath + separator)) {
                message.error('不能移动到自身或其子目录');
                return;
            }

            // 检查目标路径是否已存在同名文件/文件夹
            try {
                const exists = await window.electronAPI.fileExists(finalTargetPath);
                if (exists) {
                    message.error(`目标位置已存在同名文件或文件夹: ${fileName}`);
                    return;
                }
            } catch (error) {
                // 文件不存在是正常情况，继续执行
            }

            // 执行移动操作
            const success = await window.electronAPI.moveFile(dragPath, finalTargetPath);
            if (success) {
                message.success('文件移动成功');

                // 如果移动的是当前预览的文件，更新当前文件路径
                if (currentFileRef.current === dragPath) {
                    setCurrentFile(finalTargetPath);
                }

                // 刷新文件树
                resetTree();

                // 移动完成后自动展开文件树中的相关文件夹，方便用户查看结果
                setTimeout(() => {
                    // 确定要展开的文件夹路径
                    const folderToExpand = dropToGap ? targetPath : dropPath;

                    // 将目标文件夹添加到展开的键列表中
                    setExpandedKeys(prev => {
                        const newExpandedKeys = new Set(prev);
                        newExpandedKeys.add(folderToExpand);
                        const parentPaths = getAllParentPaths(folderToExpand);
                        parentPaths.forEach(path => newExpandedKeys.add(path));
                        return Array.from(newExpandedKeys);
                    });

                    // 如果移动的是文件，也选中它
                    if (dragNode.isLeaf) {
                        setSelectedKeys([finalTargetPath]);
                    }
                }, 100);
            } else {
                message.error('移动失败');
            }
        } catch (error) {
            console.error('移动文件失败:', error);
            // 提供更具体的错误信息
            if (error.message.includes('ENOTEMPTY')) {
                message.error('目标文件夹非空');
            } else if (error.message.includes('EISDIR')) {
                message.error('不能移动到目录路径');
            } else {
                message.error('移动失败');
            }
        }
    };

    const handleShowRootToggle = () => {
        const newValue = !showRootFolder;
        setShowRootFolder(newValue);
        storage.set('filetree-show-root', newValue);
    };

    const handleToggleExpand = () => {
        setIsExpanded(!isExpanded);
    };

    const handleFocusCurrent = () => {
        console.log('handleFocusCurrent', currentFile);
        if (currentFile) {
            const parentPaths = getAllParentPaths(currentFile);
            setExpandedKeys(parentPaths);
            setSelectedKeys([currentFile]);
        }
    };

    const handleCreateFile = async (folderPath?: string | React.MouseEvent<HTMLElement>) => {
        const targetFolder = typeof folderPath === 'string' ? folderPath : currentFolder;
        if (!targetFolder) return;

        try {
            const result = await window.electronAPI.addFile(targetFolder);
            if (result.success && result.filePath) {
                message.success('文件创建成功');
                // 更新树结构并聚焦到新文件
                resetTree();
                setCurrentFile(result.filePath);
            } else {
                message.error('创建失败');
            }
        } catch (error) {
            console.error('创建文件失败:', error);
            message.error('创建失败');
        }
    };

    const handleCreateFolder = async (folderPath?: string | React.MouseEvent<HTMLElement>) => {
        const targetFolder = typeof folderPath === 'string' ? folderPath : currentFolder;
        if (!targetFolder) return;

        try {
            const result = await window.electronAPI.addFolder(targetFolder);
            if (result.success && result.folderPath) {
                message.success('文件夹创建成功');
                // 更新树结构
                resetTree();
            } else {
                message.error('创建失败');
            }
        } catch (error) {
            console.error('创建文件夹失败:', error);
            message.error('创建失败');
        }
    };

    const handleExternalDrop = async (e: React.DragEvent<HTMLDivElement>, targetFolder: string = currentFolder) => {
        if (isTreeDragging.current) return;

        e.preventDefault();
        e.stopPropagation();
        console.log('[外部拖拽onDrop] 释放文件');
        console.log('拖拽数据:', e.dataTransfer);
        console.log('文件数量:', e.dataTransfer.files.length);
        console.log('文件列表:', Array.from(e.dataTransfer.files).map(f => ({ name: f.name, size: f.size, type: f.type })));

        const files = Array.from(e.dataTransfer.files);

        // 拖入操作：从外部拖入
        if (files.length === 0) return;
        if (!targetFolder) {
            message.error('没有打开的文件夹');
            return;
        }

        try {
            let fileCount = 0;
            let folderCount = 0;
            const errorMessages: string[] = [];

            for (const file of files) {
                // 使用 webUtils.getPathForFile 获取文件路径
                const filePath = window.electronAPI.getFilePath(file);
                if (!filePath) {
                    errorMessages.push(`${file.name} 无法获取路径`);
                    continue;
                }

                const result = await window.electronAPI.importFile(filePath, targetFolder);
                if (result.success) {
                    // 根据导入结果判断是文件还是文件夹
                    if (result.targetPath) {
                        try {
                            const stats = await window.electronAPI.getFileInfo(result.targetPath);
                            if (stats && stats.isDirectory) {
                                folderCount++;
                            } else {
                                fileCount++;
                            }
                        } catch (error) {
                            fileCount++; // 默认当作文件
                        }
                    } else {
                        fileCount++;
                    }
                } else {
                    errorMessages.push(result.error || `${file.name} 导入失败`);
                }
            }

            if (fileCount > 0 || folderCount > 0) {
                let messageText = '';
                const parts: string[] = [];
                if (folderCount > 0) {
                    parts.push(`${folderCount} 个文件夹`);
                }
                if (fileCount > 0) {
                    parts.push(`${fileCount} 个文件`);
                }
                messageText = parts.join(' 和 ') + ' 导入成功';

                if (errorMessages.length > 0) {
                    message.warning(`${messageText}，${errorMessages.length} 个失败`);
                } else {
                    message.success(messageText);
                }
                resetTree();

                // 稍后展开文件夹，确保树结构更新完成
                setTimeout(() => {
                    const parentPaths = getAllParentPaths(targetFolder);
                    setExpandedKeys(Array.from(new Set([...expandedKeys, ...parentPaths, targetFolder])));
                }, 100);
            } else if (errorMessages.length > 0) {
                message.error(errorMessages[0]);
            }
        } catch (error) {
            console.error('导入文件失败:', error);
            message.error('导入文件失败');
        }
    };

    useEffect(() => {
        resetTree();
    }, [currentFolder, showRootFolder]);

    useEffect(() => {
        if (!currentFile) return;

        // 检查文件是否存在于树节点列表中，用于新建文件，重命名文件等情况
        const fileExists = isFileInNodeList(currentFile, dataNodeList);
        if (!fileExists) {
            resetTree();
            return;
        }

        if (selectedKeys.includes(currentFile)) return;

        setTimeout(() => {
            if (currentFile) {
                // 设置选中状态并展开父节点，并保留当前展开状态
                setSelectedKeys([currentFile]);
                const parentPaths = getAllParentPaths(currentFile);
                const newExpandedKeys = Array.from(new Set([...expandedKeys, ...parentPaths]));
                setExpandedKeys(newExpandedKeys);
            }
        }, 100);
    }, [currentFile]);

    useEffect(() => {
        const debouncedSearch = (text: string) => {
            const timer = setTimeout(() => {
                setDebouncedSearchText(text);
            }, 500);

            return () => clearTimeout(timer);
        };

        const cleanup = debouncedSearch(searchText);
        return cleanup;
    }, [searchText]);

    useEffect(() => {
        if (debouncedSearchText.trim() && fileTree) {
            setSearchLoading(true);

            setTimeout(() => {
                const searchTerm = debouncedSearchText.trim().toLowerCase();
                let resultCount = 0;
                let searchResults: FileNode | null = null;

                const traverse = (node: FileNode): FileNode | null => {
                    const nodeMatches = node.name.toLowerCase().includes(searchTerm);

                    const filteredChildren: FileNode[] = [];
                    if (node.isDirectory && node.children) {
                        for (const child of node.children) {
                            const filteredChild = traverse(child);
                            if (filteredChild) {
                                filteredChildren.push(filteredChild);
                            }
                        }
                    }

                    if (nodeMatches || filteredChildren.length > 0) {
                        if (nodeMatches) {
                            resultCount += 1;
                        }
                        return {
                            ...node,
                            children: filteredChildren.length > 0 ? filteredChildren : undefined
                        };
                    }

                    return null;
                };

                searchResults = fileTree ? traverse(fileTree) : null;

                if (searchResults) {
                    const fileNodes = showRootFolder ? [searchResults] : searchResults.children || [];
                    const searchDataNodes = fileNodes.map(node => transformToTreeDataNode(node, debouncedSearchText.trim()));
                    setDataNodeList(searchDataNodes);
                    if (resultCount <= 300) {
                        const getSearchResultKeys = (nodes: DataNode[]): string[] => {
                            const keys: string[] = [];
                            nodes.forEach(node => {
                                if (node.children && node.children.length > 0) {
                                    keys.push(node.key as string);
                                    keys.push(...getSearchResultKeys(node.children));
                                }
                            });
                            return keys;
                        };
                        setExpandedKeys(getSearchResultKeys(searchDataNodes));
                    } else {
                        setExpandedKeys([searchDataNodes[0].key as string]);
                    }
                } else {
                    setDataNodeList([]);
                    setExpandedKeys([]);
                    resultCount = 0;
                }
                setSearchResultCount(resultCount);
                setSearchLoading(false);
            }, 10);
        } else {
            setSearchLoading(false);
            setSearchResultCount(0);
        }
    }, [debouncedSearchText]);

    useEffect(() => {
        const handleExpandCollapse = async () => {
            if (isExpanded) {
                const tree = await window.electronAPI.getFileTree(currentFolder);
                if (tree) {
                    const rootDataNode = transformToTreeDataNode(tree);
                    setDataNodeList(showRootFolder ? [rootDataNode] : rootDataNode.children || []);

                    const getAllNonLeafKeys = (node: DataNode): string[] => {
                        const keys: string[] = [];
                        if (node.children && node.children.length > 0) {
                            keys.push(node.key as string);

                            for (const child of node.children) {
                                keys.push(...getAllNonLeafKeys(child));
                            }
                        }
                        return keys;
                    };

                    const allKeys = getAllNonLeafKeys(rootDataNode);
                    setExpandedKeys(allKeys);
                }
            } else {
                setExpandedKeys([]);
            }
            setInitialLoading(false);
        };

        setInitialLoading(true);
        setTimeout(() => {
            handleExpandCollapse();
        }, 10);
    }, [isExpanded]);

    return (
        <div style={{
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: 'var(--xt-bg-subtle)'
        }}>
            <div style={{
                borderBottom: '1px solid var(--xt-border-light)',
                margin: '8px 0px 0px 0px'
            }}>
                {!showSearchBox ? (
                    <div style={{
                        padding: '8px 12px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center'
                    }}>
                        <Space align="center">
                            <Tooltip title="显示主目录">
                                <Button
                                    size="small"
                                    icon={<HomeOutlined />}
                                    onClick={handleShowRootToggle}
                                    type={showRootFolder ? "primary" : "text"}
                                    ghost
                                />
                            </Tooltip>

                            <Tooltip title="创建文件">
                                <Button
                                    size="small"
                                    icon={<FileAddOutlined />}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        handleCreateFile();
                                    }}
                                    type="text"
                                />
                            </Tooltip>
                            <Tooltip title="创建文件夹">
                                <Button
                                    size="small"
                                    icon={<FolderAddOutlined />}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        handleCreateFolder();
                                    }}
                                    type="text"
                                />
                            </Tooltip>
                        </Space>

                        <Space align="center">
                            <Tooltip title="搜索文件">
                                <Button
                                    size="small"
                                    icon={<SearchOutlined />}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setShowSearchBox(true)
                                        loadFileTree();
                                    }}
                                    type="text"
                                />
                            </Tooltip>

                            <Tooltip title={isExpanded ? "折叠所有" : "展开所有"}>
                                <Button
                                    size="small"
                                    icon={isExpanded ? <CompressOutlined /> : <ExpandOutlined />}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        handleToggleExpand();
                                    }}
                                    type="text"
                                />
                            </Tooltip>

                            <Tooltip title="聚焦当前文件">
                                <Button
                                    size="small"
                                    icon={<AimOutlined />}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        handleFocusCurrent();
                                    }}
                                    type="text"
                                    disabled={!currentFile}
                                />
                            </Tooltip>
                        </Space>
                    </div>
                ) : (
                    <div style={{
                        padding: '8px 12px'
                    }}>
                        <Input
                            size="small"
                            placeholder="搜索文件..."
                            prefix={<SearchOutlined />}
                            value={searchText}
                            onChange={(e) => setSearchText(e.target.value)}
                            suffix={
                                <Space size="small">
                                    {searchLoading && <LoadingOutlined spin />}
                                    {!searchLoading && searchResultCount > 0 && (
                                        <span style={{ fontSize: '12px', color: 'var(--xt-text-secondary)' }}>
                                            {searchResultCount} 个结果
                                        </span>
                                    )}
                                    <Button
                                        size="small"
                                        icon={<CloseOutlined />}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setShowSearchBox(false);
                                            setSearchText('');
                                            setDebouncedSearchText('');
                                            setSearchResultCount(0);
                                            resetTree();
                                        }}
                                        type="text"
                                    />
                                </Space>
                            }
                            style={{ width: '100%' }}
                            autoFocus
                        />
                    </div>
                )}
            </div>

            <div
                style={{
                    flex: 1,
                    overflowY: 'auto',
                    overflowX: 'hidden'
                }}
                onDragOver={(e) => {
                    e.preventDefault();
                }}
                onDrop={(e) => handleExternalDrop(e as React.DragEvent<HTMLDivElement>, currentFolder)}
            >
                {initialLoading ? (
                    <Flex style={{ height: '100%' }} align="center" justify="center">
                        <LoadingOutlined style={{ fontSize: 24 }} spin />
                    </Flex>
                ) : dataNodeList.length > 0 ? (
                    <Tree<DataNode>
                        treeData={dataNodeList}
                        blockNode
                        showLine
                        switcherIcon={(nodeProps) => (
                            <RotatingSwitcherIcon expanded={nodeProps.expanded} />
                        )}
                        selectedKeys={selectedKeys}
                        expandedKeys={expandedKeys}
                        loadedKeys={loadedKeys}
                        onSelect={handleTreeSelect}
                        onExpand={handleTreeExpand}
                        loadData={onLoadData}
                        onLoad={handleLoadedKeys}
                        onDrop={handleDrop}
                        onDragStart={handleDragStart}
                        onDragEnd={handleDragEnd}
                        onDragEnter={handleTreeDragEnter}
                        onDragOver={handleTreeDragOver}
                        onDragLeave={handleTreeDragLeave}
                        draggable={{ icon: false }}
                        expandAction="click"
                        style={{ padding: '8px 0', backgroundColor: 'transparent' }}
                        styles={{ root: { backgroundColor: 'transparent' } }}
                    />
                ) : (
                    <Flex style={{ height: '100%' }} align="center" justify="center">
                        <Empty
                            description={
                                debouncedSearchText.trim() ? "没有找到匹配的文件或文件夹" : "没有可显示的内容"
                            }
                        />
                    </Flex>
                )}
            </div>

            {/* 字幕生成对话框 */}
            <Modal
                title="生成字幕"
                open={subtitleModalOpen}
                onCancel={() => setSubtitleModalOpen(false)}
                onOk={async () => {
                    try {
                        const dirPath = dirname(subtitleTargetFile);
                        const result = await window.electronAPI.openTerminal(dirPath, subtitleCommand);
                        if (result.success) {
                            message.success('终端已打开，命令正在执行中...');
                        } else {
                            message.error('打开终端失败: ' + (result.error || '未知错误'));
                        }
                    } catch (error) {
                        console.error('打开终端失败:', error);
                        message.error('打开终端失败');
                    }
                    setSubtitleModalOpen(false);
                }}
                okText="执行命令"
                cancelText="取消"
                width={600}
            >
                <div style={{ marginBottom: 16 }}>
                    <p style={{ marginBottom: 8, color: 'var(--xt-text-secondary)' }}>
                        视频文件: <strong>{basename(subtitleTargetFile)}</strong>
                    </p>
                    <p style={{ marginBottom: 8, color: 'var(--xt-text-secondary)', fontSize: 12 }}>
                        字幕将生成在视频同目录下，文件名与视频相同，格式为 .vtt
                    </p>
                </div>
                <div>
                    <label style={{ display: 'block', marginBottom: 8, fontWeight: 500 }}>
                        命令行 (可编辑):
                    </label>
                    <Input.TextArea
                        value={subtitleCommand}
                        onChange={(e) => setSubtitleCommand(e.target.value)}
                        rows={4}
                        placeholder="输入 whisper 命令..."
                    />
                </div>
                <div style={{ marginTop: 16, padding: 12, backgroundColor: 'var(--xt-color-warning-bg)', border: '1px solid var(--xt-color-warning-border)', borderRadius: 4 }}>
                    <p style={{ margin: 0, fontSize: 12, color: 'var(--xt-color-warning)' }}>
                        <strong>提示:</strong> 执行此命令需要本地已安装 Python 和 openai-whisper 库。
                    </p>
                </div>
            </Modal>
        </div>
    );
};