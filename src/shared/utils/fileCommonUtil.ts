// =======================================
// 类型定义
// =======================================
export type DetectedFileType = 'text' | 'image' | 'video' | 'audio' | 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'doc' | 'other';

// =======================================
// 常量定义
// =======================================

// 文件扩展名集合
const FILE_EXTENSIONS = {
  // 图片文件扩展名
  IMAGE: new Set([
    'png','jpg','jpeg','gif','bmp','webp','svg','tiff','ico','avif'
  ]),
  
  // 视频文件扩展名
  VIDEO: new Set([
    'mp4','webm','ogg','ogv','mov','m4v','avi','mkv','rm','rmvb','3gp'
  ]),
  
  // PDF文件扩展名
  PDF: new Set(['pdf']),
  
  // DOCX文件扩展名
  DOCX: new Set(['docx']),
  
  // DOC文件扩展名
  DOC: new Set(['doc']),
  
  // PPTX文件扩展名
  PPTX: new Set(['pptx']),

  // XLSX文件扩展名
  XLSX: new Set(['xlsx']),

  // 添加一个 officparser 支持的文件扩展名
  OFFICE_PARSER_SUPPORTED: new Set([
    'docx','pptx','xlsx','odt','odp','ods','pdf','rtf'
  ]),

  
  // 音频文件扩展名
  AUDIO: new Set([
    'mp3','wav','ogg','oga','m4a','m4b','aac','flac','weba','opus','mka'
  ]),
  
  // 文本文件扩展名
  TEXT: new Set([
    'txt','md','json','log','csv','tsv','ini','conf','cfg','env','yaml','yml','xml',
    'html','htm','css','scss','less',
    'js','jsx','ts','tsx',
    'py','rb','go','rs','java','kt','swift','c','h','cpp','hpp','cs','php','sh','bat','ps1',
    // 字幕文件
    'srt','ass','ssa','sub','vtt','lrc',
    // 其他程序文件
    'lua','pl','pm','tcl','sql','r','dart','scala','groovy','gradle',
    // 文档标记语言
    'tex','bib',
    // 配置和数据文件
    'toml','tf','tfvars','proto','graphql','gql',
    // 脚本文件
    'awk','sed',
    // 函数式编程语言
    'hs','lhs','elm','erl','hrl','ex','exs','fs','fsx',
    // 输出文件
    'out'
  ])
};

// 文件类型显示名称映射
const FILE_TYPE_DISPLAY_NAMES: Record<DetectedFileType, string> = {
  text: '文本文件',
  image: '图片文件',
  video: '视频文件',
  audio: '音频文件',
  pdf: 'PDF文件',
  docx: 'DOCX文件',
  pptx: 'PPTX文件',
  xlsx: 'XLSX文件',
  doc: 'DOC文件',
  other: '其他文件'
};

// electron 支持的媒体格式的后缀列表
// 依据 Electron 39（Chromium 142）本地实测：以下后缀用 <video src="file://..."> 均可加载
// 不支持：avi / flv / wmv / asf / mpg(mpeg) / ts / m2ts / rm / rmvb / aiff(aif) / wma / ac3 / mp2
// 注意：mkv/mka 的 MIME(video/x-matroska) 在 Chromium 142 里尚未标记为支持，
// 靠内容嗅探播放，因此容器内编码需是 Chromium 能解的（H.264/H.265、VP8/VP9/AV1、AAC/Opus/Vorbis/FLAC/MP3）
export const ELECTRON_SUPPORTED_MEDIA_FORMATS = [
  // 视频容器
  'mp4', 'm4v', 'mov', 'mkv', 'webm', 'ogv', '3gp',
  // 音频容器
  'mp3', 'wav', 'flac', 'm4a', 'm4b', 'aac', 'ogg', 'oga', 'opus', 'weba', 'mka'
];

/**
 * 检查媒体格式是否被 Electron 支持
 * @param fileName 文件名或路径
 */
export function isElectronSupportedMedia(fileName: string): boolean {
  const ext = getExtension(fileName).toLowerCase();
  return ELECTRON_SUPPORTED_MEDIA_FORMATS.includes(ext);
}

// =======================================
// 文件类型检测
// =======================================

/**
 * 获取文件扩展名（小写）
 * @param name 文件名或路径
 */
export function getExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  // 处理隐藏文件（以.开头的文件）
  const fileName = basename(name);
  if (idx === -1 || fileName.startsWith('.')) return '';
  return name.slice(idx + 1).toLowerCase();
}

/**
 * 检测文件类型
 * @param name 文件名或路径
 */
export function detectFileType(name: string): DetectedFileType {
  const ext = getExtension(name);
  if (FILE_EXTENSIONS.IMAGE.has(ext)) return 'image';
  if (FILE_EXTENSIONS.AUDIO.has(ext)) return 'audio';
  if (FILE_EXTENSIONS.VIDEO.has(ext)) return 'video';
  if (FILE_EXTENSIONS.PDF.has(ext)) return 'pdf';
  if (FILE_EXTENSIONS.DOCX.has(ext)) return 'docx';
  if (FILE_EXTENSIONS.DOC.has(ext)) return 'doc';
  if (FILE_EXTENSIONS.PPTX.has(ext)) return 'pptx';
  if (FILE_EXTENSIONS.XLSX.has(ext)) return 'xlsx';
  if (FILE_EXTENSIONS.TEXT.has(ext)) return 'text';
  return 'other';
}

/**
 * 判断是否为文本文件
 * @param name 文件名或路径
 */
export function isTextFile(name: string): boolean {
  return detectFileType(name) === 'text';
}

/**
 * 判断是否为图片文件
 * @param name 文件名或路径
 */
export function isImageFile(name: string): boolean {
  return detectFileType(name) === 'image';
}

/**
 * 判断是否为视频文件
 * @param name 文件名或路径
 */
export function isVideoFile(name: string): boolean {
  return detectFileType(name) === 'video';
}

/**
 * 判断是否为 officeparser 支持的文件格式
 * @param name 文件名或路径
 */
export function isOfficeParserSupported(name: string): boolean {
  const ext = getExtension(name).toLowerCase();
  return FILE_EXTENSIONS.OFFICE_PARSER_SUPPORTED.has(ext);
}

/**
 * 判断是否为PDF文件
 * @param name 文件名或路径
 */
export function isPdfFile(name: string): boolean {
  return detectFileType(name) === 'pdf';
}

/**
 * 判断是否为PPTX文件
 * @param name 文件名或路径
 */
export function isPptxFile(name: string): boolean {
  return detectFileType(name) === 'pptx';
}

/**
 * 判断是否为XLSX文件
 * @param name 文件名或路径
 */
export function isXlsxFile(name: string): boolean {
  return detectFileType(name) === 'xlsx';
}

/**
 * 判断是否为DOC文件
 * @param name 文件名或路径
 */
export function isDocFile(name: string): boolean {
  return detectFileType(name) === 'doc';
}

/**
 * 判断是否为音频文件
 * @param name 文件名或路径
 */
export function isAudioFile(name: string): boolean {
  return detectFileType(name) === 'audio';
}

/**
 * 判断文件是否可搜索（文本文件、parser支持的文件、DOC文件）
 * @param name 文件名或路径
 */
export function isSearchableFile(name: string): boolean {
  return isTextFile(name) || isOfficeParserSupported(name) || isDocFile(name);
}


// =======================================
// 路径处理
// =======================================

/**
 * 获取目录名
 * @param filePath 文件路径
 */
export function dirname(filePath: string): string {
  // 处理不同平台的路径分隔符
  const parts = filePath.split(/[/\\]/);
  parts.pop();
  return parts.join('/');
}

/**
 * 拼接路径
 * @param paths 路径片段
 */
export function join(...paths: string[]): string {
  // 处理不同平台的路径分隔符
  const normalizedPaths = paths.map(path => path.replace(/\\/g, '/'));
  return normalizedPaths.join('/');
}

/**
 * 获取文件名或文件夹名
 * @param filePath 文件或文件夹路径
 */
export function basename(filePath: string): string {
  // 移除末尾的路径分隔符
  const normalizedPath = filePath.replace(/[/\\]+$/, '');
  const parts = normalizedPath.split(/[/\\]/);
  return parts[parts.length - 1];
}

/**
 * 获取文件名（不包含扩展名）
 * @param filePath 文件路径
 */
export function nameWithoutExtension(filePath: string): string {
  const filename = basename(filePath);
  const idx = filename.lastIndexOf('.');
  if (idx === -1) return filename;
  return filename.slice(0, idx);
}

/**
 * 规范化路径分隔符
 * @param filePath 文件路径
 */
export function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

/**
 * 转换为文件URL
 * @param absolutePath 绝对路径
 */
export function toFileUrl(absolutePath: string): string {
  // Normalize path separators to / for URL
  const normalizedPath = normalizePath(absolutePath);
  
  // Handle Windows drive letters (e.g., C:) by adding three slashes
  // and not encoding the drive letter colon
  if (normalizedPath.match(/^[A-Za-z]:\//)) {
    const driveLetter = normalizedPath.substring(0, 2); // e.g., "C:"
    const restOfPath = normalizedPath.substring(2); // e.g., "/Users/..."
    const encodedRest = restOfPath.split('/').map(encodeURIComponent).join('/');
    return `file:///${driveLetter}${encodedRest}`;
  }
  
  // For non-Windows paths or paths without drive letters
  return `file://${normalizedPath.split('/').map(encodeURIComponent).join('/')}`;
}

// =======================================
// 文件信息格式化
// =======================================

/**
 * 格式化文件大小
 * @param bytes 字节数
 */
export function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  
  if (i === 0) {
    // 如果是字节单位，不显示小数
    return `${bytes} ${sizes[i]}`;
  } else {
    // 其他单位保留两位小数
    const size = (bytes / Math.pow(k, i)).toFixed(2);
    return `${size} ${sizes[i]}`;
  }
}

// =======================================
// 文本处理
// =======================================

/**
 * 截断文本
 * @param text 原始文本
 * @param maxLength 最大长度
 */
export function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.substring(0, maxLength) + '...';
}

// =======================================
// 文件操作辅助
// =======================================

/**
 * 判断是否为隐藏文件（以.开头）
 * @param name 文件名
 */
export function isHiddenFile(name: string): boolean {
  return name.startsWith('.');
}

/**
 * 获取文件类型的显示名称
 * @param type 文件类型
 */
export function getFileTypeDisplayName(type: DetectedFileType): string {
  return FILE_TYPE_DISPLAY_NAMES[type] || '未知文件';
}
