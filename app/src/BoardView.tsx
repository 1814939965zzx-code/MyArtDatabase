"use client";
import { apiRequest } from "./api";

/* eslint-disable react-hooks/exhaustive-deps, react-hooks/set-state-in-effect */

import { AlignCenter, AlignLeft, AlignRight, ArrowDownToLine, ArrowUpToLine, Bold, Check, ChevronDown, Circle, Eye, EyeOff, Frame, ImagePlus, Italic, Maximize2, Minimize2, Minus, MousePointer2, MoveHorizontal, MoveVertical, MoveUpRight, Pencil, Plus, Square, Strikethrough, Tag as TagIcon, Trash2, Type, Underline } from "lucide-react";
import { DragEvent, KeyboardEvent, MouseEvent, PointerEvent, useEffect, useRef, useState, type CSSProperties } from "react";
import { notifyUnauthorized } from "./api";
import { DeletionToast } from "./DeletionToast";
import { newSyncId, useBoardSync, type SyncFrame, type SyncItem } from "./sync/boardSync";
import { useViewportGestures } from "./useViewportGestures";
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  Input,
  MenuItem,
  SearchInput,
  Spinner,
  SyncStatusDot,
  Tag as TagChip,
  cn,
} from "./ui";

type Asset = { id: string; name: string; thumbnailUrl: string | null; tags: string[]; width: number; height: number };
type CanvasSummary = { id: string; projectId: string; name: string; revision: number; itemCount: number };
type Point = { x: number; y: number };
type ShapeKind = "freehand" | "rect" | "ellipse" | "arrow" | "line";
type ShapePayload = { kind: ShapeKind; stroke: string; strokeWidth: number; points?: Point[] };
type TextAlign = "left" | "center" | "right";
type VerticalAlign = "top" | "middle" | "bottom";
type TextPayload = {
  text: string;
  color: string;
  fontSize: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikeThrough?: boolean;
  textAlign?: TextAlign;
  verticalAlign?: VerticalAlign;
  autoWidth?: boolean;
  autoHeight?: boolean;
};
type ItemPayload = ShapePayload | TextPayload;
type CanvasItem = {
  id: string; canvasId: string; assetId: string | null; type: "image" | "shape" | "text";
  parentFrameId: string | null; x: number; y: number; width: number; height: number;
  zIndex: number; rotation: number; name: string | null; thumbnailUrl: string | null;
  payload: ItemPayload | null; lastRev?: number;
};
type CanvasData = { canvas: CanvasSummary & { frames?: PageFrame[] }; items: CanvasItem[] };
type PageFrame = { id: string; name: string; x: number; y: number; width: number; height: number };
type Tool = "pointer" | "text" | "pen" | "rect" | "ellipse" | "arrow" | "line";
type Interaction = {
  itemId: string; pointerId: number; mode: "move" | "resize";
  startX: number; startY: number; x: number; y: number; width: number; height: number;
  itemStarts: Record<string, { x: number; y: number }>;
  // 拖动开始时的完整元素快照，供 Ctrl/Cmd+Z 恢复移动前的位置与 Frame 归属
  itemSnapshots: Record<string, CanvasItem>;
  direction?: ResizeDirection;
};
type PanState = { pointerId: number; startX: number; startY: number; originX: number; originY: number };
type FrameMoveState = { pointerId: number; frameIds: string[]; startX: number; startY: number; frameStarts: Record<string, { x: number; y: number }>; frameSnapshots: PageFrame[]; itemStarts: Record<string, { x: number; y: number }>; itemSnapshots: Record<string, CanvasItem>; group: boolean };
type ResizeDirection = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";
type FrameResizeState = { pointerId: number; frameId: string; direction: ResizeDirection; startX: number; startY: number; frame: PageFrame };
type MarqueeState = { pointerId: number; startX: number; startY: number; currentX: number; currentY: number; preservedItemIds: string[]; preservedFrameIds: string[] };
type SnapGuides = { vertical: number[]; horizontal: number[] };
type LegacyFrameSettings = { name: string; width: number; height: number };
type DrawState = { pointerId: number; tool: Tool; start: Point; current: Point; points: Point[] };
// Ctrl/Cmd+Z 撤销栈：记录移动与删除（元素/Frame，含整组移动与批量删除）
type BoardUndoEntry = {
  kind: "move" | "delete";
  canvasId: string;
  frameSnapshots: PageFrame[];
  itemSnapshots: CanvasItem[];
};

const DEFAULT_FRAME_WIDTH = 1920;
const DEFAULT_FRAME_HEIGHT = 1080;
const MIN_FRAME_WIDTH = 1;
const MIN_FRAME_HEIGHT = 1;
const INITIAL_ZOOM = .72;
const MIN_ZOOM = .2;
const MAX_ZOOM = 4;
/** 自动宽度文本的限宽：短文本贴合内容，长文本在限宽内自动换行。 */
const AUTO_WIDTH_MAX = 360;
const SNAP_DISTANCE_PX = 7;
const RESIZE_DIRECTIONS: ResizeDirection[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const TOOLS: { id: Tool; icon: typeof MousePointer2; label: string; shortcut?: string }[] = [
  { id: "pointer", icon: MousePointer2, label: "选择", shortcut: "V" },
  { id: "text", icon: Type, label: "文本", shortcut: "T" },
  { id: "pen", icon: Pencil, label: "手绘" },
  { id: "rect", icon: Square, label: "矩形", shortcut: "R" },
  { id: "ellipse", icon: Circle, label: "椭圆", shortcut: "O" },
  { id: "arrow", icon: MoveUpRight, label: "箭头" },
  { id: "line", icon: Minus, label: "直线" },
];

/** 文本垂直对齐图标：方框内三条文字线位于顶部/中部/底部。 */
function TextVerticalAlignIcon({ position }: { position: "top" | "middle" | "bottom" }) {
  const ys = position === "top" ? [7.5, 10, 12.5] : position === "middle" ? [10, 12, 14] : [12.5, 15, 17.5];
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true">
      <rect x="3.5" y="3.5" width="17" height="17" rx="2.5" />
      {ys.map((y, index) => <line key={y} x1={7} y1={y} x2={index === 1 ? 13.5 : 17} y2={y} />)}
    </svg>
  );
}

/** 文本显示样式：对齐、加粗、斜体、下划线、删除线、自动宽度与垂直对齐统一从这里取。 */
function textDisplayStyle(payload: TextPayload | null, fallbackColor: string): CSSProperties {
  return {
    color: payload?.color || fallbackColor,
    fontSize: payload?.fontSize || 18,
    lineHeight: 1.35,
    textAlign: payload?.textAlign || "left",
    fontWeight: payload?.bold ? 700 : 400,
    fontStyle: payload?.italic ? "italic" : "normal",
    textDecoration: [payload?.underline ? "underline" : "", payload?.strikeThrough ? "line-through" : ""].filter(Boolean).join(" ") || "none",
    // 始终 pre-wrap：保留手动换行（\n 与 <br>），长行在框宽（自动宽度时为限宽）内自动换行。
    whiteSpace: "pre-wrap",
    justifyContent: payload?.verticalAlign === "middle" ? "center" : payload?.verticalAlign === "bottom" ? "flex-end" : "flex-start",
  };
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await apiRequest(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  if (response.status === 401) notifyUnauthorized();
  const data = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(data.error || "请求失败");
  return data;
}

/** 顶部浮层（素材详情、弹窗、确认框）打开时，Esc 优先关闭浮层，不退出专注模式。 */
function hasOpenOverlay() {
  return Boolean(document.querySelector('.modal-backdrop, .dimension-editor-backdrop, .asset-drawer, .frame-delete-backdrop, [role="dialog"]'));
}

/** 弹窗/确认框打开时把撤销快捷键让给浮层（素材详情抽屉不阻塞撤销）。 */
function hasBlockingOverlay() {
  return Boolean(document.querySelector('.modal-backdrop, .dimension-editor-backdrop, .frame-delete-backdrop, [role="dialog"]'));
}

function defaultFrame(canvasId: string): PageFrame {
  return { id: `frame-${canvasId}-1`, name: "Frame 1", x: 0, y: 0, width: DEFAULT_FRAME_WIDTH, height: DEFAULT_FRAME_HEIGHT };
}

/** 按素材原图宽高比计算插入尺寸；缺失尺寸时退回 3:4。 */
function aspectSize(asset: Asset, targetWidth: number) {
  const w = asset.width || 0; const h = asset.height || 0;
  if (w > 0 && h > 0) return { width: targetWidth, height: Math.max(2, Math.round(targetWidth * h / w)) };
  return { width: targetWidth, height: Math.round(targetWidth * 3 / 4) };
}

export function BoardView({ projectId, assets, onMessage, onSelectAsset, readOnly = false }: {
  projectId: string; assets: Asset[]; onMessage: (message: string) => void; onSelectAsset: (assetId: string) => void;
  /** 游客只读：保留平移/缩放/专注与双击查看详情，隐藏所有编辑工具并禁用拖动、框选、新建。 */
  readOnly?: boolean;
}) {
  const [canvases, setCanvases] = useState<CanvasSummary[]>([]);
  const [canvasId, setCanvasId] = useState("");
  const [canvas, setCanvas] = useState<CanvasSummary | null>(null);
  const [items, setItems] = useState<CanvasItem[]>([]);
  const [framesByCanvas, setFramesByCanvas] = useState<Record<string, PageFrame[]>>({});
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [selectedFrameIds, setSelectedFrameIds] = useState<string[]>([]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [marquee, setMarquee] = useState<MarqueeState | null>(null);
  const [snapGuides, setSnapGuides] = useState<SnapGuides>({ vertical: [], horizontal: [] });
  const [view, setView] = useState({ zoom: INITIAL_ZOOM, x: 0, y: 0 });
  const [loading, setLoading] = useState(true);
  const [assetTrayOpen, setAssetTrayOpen] = useState(true);
  // 专注/全屏模式：与维度预览工具栏的“放大”一致——画板以固定层覆盖整个浏览器可视区（页面内部实现，不调用浏览器 Fullscreen）
  const [focusMode, setFocusMode] = useState(false);
  const [panning, setPanning] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const [pageNameDraft, setPageNameDraft] = useState("");
  const [editingFrameId, setEditingFrameId] = useState<string | null>(null);
  const [frameNameDraft, setFrameNameDraft] = useState("");
  const [frameMenu, setFrameMenu] = useState<{ frameId: string; x: number; y: number } | null>(null);
  const [itemMenu, setItemMenu] = useState<{ itemId: string; x: number; y: number } | null>(null);
  // 删除画板 Page：立即隐藏并切走，5 秒撤销窗口结束后才提交服务端删除
  const [pendingCanvasDeletion, setPendingCanvasDeletion] = useState<{
    token: string; canvas: CanvasSummary; index: number; seconds: number;
  } | null>(null);
  const canvasDeleteTimer = useRef<number | null>(null);
  const pendingCanvasIds = useRef(new Set<string>());
  const pendingCanvasDeletionRef = useRef(pendingCanvasDeletion);
  pendingCanvasDeletionRef.current = pendingCanvasDeletion;
  // 正在被拖动（移动/缩放）的 Frame：其尺寸文本只在拖动时显示
  const [frameDragId, setFrameDragId] = useState<string | null>(null);
  // ---- 标记元素（与图片混排，仅有一键隐藏开关） ----
  const [markupHidden, setMarkupHidden] = useState(false);
  const [tool, setTool] = useState<Tool>("pointer");
  const [strokeColor, setStrokeColor] = useState("#292d29");
  const [strokeWidth, setStrokeWidth] = useState(3);
  const [fontSize, setFontSize] = useState(18);
  const [drawPreview, setDrawPreview] = useState<{ kind: ShapeKind; start: Point; current: Point; points: Point[]; stroke: string; strokeWidth: number } | null>(null);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  // ---- “新建 Frame”拖拽创建态：点击按钮后按住左键拖动自定义大小，不再固定默认尺寸 ----
  const [frameMode, setFrameMode] = useState(false);
  const [frameDraft, setFrameDraft] = useState<{ start: Point; current: Point } | null>(null);
  // ---- 托盘搜索 / 标签 ----
  const [searchInput, setSearchInput] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [tagsExpanded, setTagsExpanded] = useState(false);
  const [dragHint, setDragHint] = useState<{ x: number; y: number; text: string } | null>(null);
  // ---- 持久化 refs ----
  const interaction = useRef<Interaction | null>(null);
  const panRef = useRef<PanState | null>(null);
  const frameMoveRef = useRef<FrameMoveState | null>(null);
  const frameResizeRef = useRef<FrameResizeState | null>(null);
  const marqueeRef = useRef<MarqueeState | null>(null);
  const drawRef = useRef<DrawState | null>(null);
  const frameDrawRef = useRef<{ pointerId: number; start: Point; clientX: number; clientY: number } | null>(null);
  const batchRef = useRef(false);
  const creatingDefaultPage = useRef(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  // ---- 撤销：移动/删除操作栈，固定跟随当前 Page ----
  const undoStack = useRef<BoardUndoEntry[]>([]);
  const undoRef = useRef<() => void>(() => {});
  // 正在进行的 canvas-items 保存数量：撤销前等待写入完成，避免撤销 PATCH 与保存 PATCH 乱序
  const savingRef = useRef(0);
  const framesByCanvasRef = useRef(framesByCanvas);
  framesByCanvasRef.current = framesByCanvas;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;
  const canvasIdRef = useRef(canvasId);
  canvasIdRef.current = canvasId;

  // ---- 本地优先同步：未同步改动进队列，服务器回包只合并非未同步的部分 ----
  const sync = useBoardSync({
    canvasId,
    onApplied: (applied) => {
      if (!applied.length) return;
      const byId = new Map(applied.map((entry) => [entry.id, entry]));
      setItems((current) => current.map((item) => {
        const server = byId.get(item.id);
        return server ? ({ ...item, ...server } as CanvasItem) : item;
      }));
    },
    onDrop: (keys) => {
      const dropped = new Set(keys);
      setItems((current) => current.filter((item) => !dropped.has(item.id)));
      setSelectedItemIds((current) => current.filter((id) => !dropped.has(id)));
    },
    onRevision: (revision) => {
      setCanvas((current) => current ? { ...current, revision: Math.max(current.revision, revision) } : current);
    },
  });

  /** 等待进行中的画板保存全部完成（撤销或下一次撤销前调用）。 */
  async function waitForPendingSaves() {
    await sync.flush();
  }

  // 请求代际：快照请求与批量写入都可能乱序返回，只认最后一次发出的快照。
  const fetchSeq = useRef(0);

  /** 把一批元素改动放进待上传队列（插入 / 更新 / 删除），由队列合并、串行提交、失败重试。 */
  function submitCanvasOps(ops: Array<
    { op: "insert"; item: CanvasItem } | { op: "update"; item: CanvasItem } | { op: "delete"; id: string }
  >) {
    for (const entry of ops) {
      if (entry.op === "delete") sync.markDelete(entry.id);
      else sync.markItem(entry.item as SyncItem, entry.op === "insert");
    }
  }

  const frameStorageKey = `artdatabase:frames:v2:${projectId}`;
  const legacyFrameStorageKey = `artdatabase:frame-settings:v1:${projectId}`;
  const itemFrameStorageKey = `artdatabase:frame-items:v2:${projectId}`;
  const migratedKey = `artdatabase:board-abs-coords:${projectId}`;
  const frames = canvasId ? framesByCanvas[canvasId] ?? [] : [];

  const imageItems = items.filter((item) => item.type === "image");
  const annotationItems = items.filter((item) => item.type !== "image");
  const drawingTool = tool !== "pointer" && tool !== "text";

  function selectItems(ids: string[], primaryId: string | null = ids.at(-1) ?? null) {
    // 只设置素材元素选择；是否清 Frame 由调用方按“单选/多选混合”语义决定
    const unique = [...new Set(ids)];
    setSelectedItemIds(unique);
    setSelectedItemId(primaryId && unique.includes(primaryId) ? primaryId : unique.at(-1) ?? null);
  }
  /** 选择 Frame（可多选）：同时清掉素材元素选择（单选 Frame 语义） */
  function selectFrames(ids: string[], primaryId: string | null = ids.at(-1) ?? null) {
    const unique = [...new Set(ids)];
    setSelectedItemIds([]); setSelectedItemId(null);
    setSelectedFrameIds(unique);
    setSelectedFrameId(primaryId && unique.includes(primaryId) ? primaryId : unique.at(-1) ?? null);
  }
  /** 素材元素与 Frame 同时选中（混合多选，供框选与整体拖动使用） */
  function selectMixed(itemIds: string[], frameIds: string[]) {
    const itemsUnique = [...new Set(itemIds)];
    const framesUnique = [...new Set(frameIds)];
    setSelectedItemIds(itemsUnique);
    setSelectedItemId(itemsUnique.at(-1) ?? null);
    setSelectedFrameIds(framesUnique);
    setSelectedFrameId(framesUnique.at(-1) ?? null);
  }
  function clearFrameSelection() { setSelectedFrameIds([]); setSelectedFrameId(null); }

  function nearestSnap(moving: number[], targets: number[], threshold: number) {
    let best: { delta: number; guide: number } | null = null;
    for (const source of moving) for (const target of targets) {
      const delta = target - source;
      if (Math.abs(delta) <= threshold && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, guide: target };
    }
    return best;
  }

  const frameCommitTimer = useRef<number | null>(null);

  /** 把 Frame 数组写进本地（离线兜底）并同步到服务端；拖动过程中的高频改动会合并成一次提交。 */
  function applyFrames(next: Record<string, PageFrame[]>, commit: boolean) {
    setFramesByCanvas(next);
    try { window.localStorage.setItem(frameStorageKey, JSON.stringify(next)); } catch { /* Local preferences are optional. */ }
    if (!canvasId) return;
    if (commit) {
      if (frameCommitTimer.current !== null) { window.clearTimeout(frameCommitTimer.current); frameCommitTimer.current = null; }
      sync.markFrames(next[canvasId] ?? []);
      return;
    }
    // 拖动中：本地立即生效，250ms 后把最新结果整体提交一次，避免每个 pointermove 都入队。
    if (frameCommitTimer.current !== null) window.clearTimeout(frameCommitTimer.current);
    frameCommitTimer.current = window.setTimeout(() => {
      frameCommitTimer.current = null;
      const activeId = canvasIdRef.current;
      if (!activeId) return;
      sync.markFrames(framesByCanvasRef.current[activeId] ?? []);
    }, 250);
  }

  function persistFrames(next: Record<string, PageFrame[]>) {
    applyFrames(next, true);
  }

  function updateFrame(frameId: string, changes: Partial<PageFrame>) {
    if (!canvasId) return;
    applyFrames({ ...framesByCanvas, [canvasId]: frames.map((entry) => entry.id === frameId ? { ...entry, ...changes } : entry) }, false);
  }

  function toCanvas(clientX: number, clientY: number): Point {
    const rect = viewportRef.current?.getBoundingClientRect();
    return { x: (clientX - (rect?.left ?? 0) - view.x) / view.zoom, y: (clientY - (rect?.top ?? 0) - view.y) / view.zoom };
  }

  async function loadCanvases(preferredId?: string) {
    const data = await json<{ canvases: CanvasSummary[] }>(`/api/canvases?projectId=${encodeURIComponent(projectId)}`);
    const visible = data.canvases.filter((entry) => !pendingCanvasIds.current.has(entry.id));
    if (!visible.length) {
      if (pendingCanvasIds.current.size) {
        // 正在撤销窗口内的最后一页：先不要自动补新 Page，等 5 秒后真正删除再补
        setCanvases([]);
        setCanvasId("");
        setLoading(false);
        return;
      }
      if (readOnly) { setCanvases([]); setCanvasId(""); setLoading(false); return; }
      if (creatingDefaultPage.current) return;
      creatingDefaultPage.current = true;
      try {
        const created = await json<{ canvas: CanvasSummary }>("/api/canvases", { method: "POST", body: JSON.stringify({ projectId, name: "Page 1" }) });
        setCanvases([created.canvas]);
        setCanvasId(created.canvas.id);
        return;
      } finally { creatingDefaultPage.current = false; }
    }
    setCanvases(visible);
    setCanvasId((current) => {
      const candidate = preferredId || current;
      return visible.some((entry) => entry.id === candidate) ? candidate : visible[0]?.id || "";
    });
  }

  /** 读取某个画板在 localStorage 里的 Frame（迁移时用作本地旧数据的来源）。 */
  function readStoredFrames(id: string): PageFrame[] {
    try {
      const raw = window.localStorage.getItem(frameStorageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as Record<string, PageFrame[]>;
      return Array.isArray(parsed[id]) ? parsed[id] : [];
    } catch { return []; }
  }

  async function loadCanvas(id: string, onlyIfNewer = false) {
    if (!id) { setCanvas(null); setItems([]); setLoading(false); return; }
    const seq = ++fetchSeq.current;
    const data = await json<CanvasData>(`/api/canvas?canvasId=${encodeURIComponent(id)}`);
    // 请求发出后已被更新的请求取代，或用户已开始新的交互 / 还有未保存的改动：丢弃这次快照，绝不覆盖本地。
    if (seq !== fetchSeq.current) return;
    if (onlyIfNewer && (
      interaction.current || panRef.current || frameMoveRef.current || frameResizeRef.current
      || drawRef.current || frameDrawRef.current || batchRef.current || sync.hasPending()
    )) return;
    const localRevision = canvasRef.current?.revision ?? 0;
    const isNewer = !onlyIfNewer || !localRevision || data.canvas.revision > localRevision;
    if (isNewer) {
      // 版本号只前进：迟到的旧快照不能把已保存的版本拉回去。
      setCanvas((current) => current
        ? { ...data.canvas, revision: Math.max(current.revision, data.canvas.revision) }
        : data.canvas);
      // 全量快照按"未同步优先"合并：未同步元素保留本地，快照里没有的非未同步元素视为已删除。
      setItems(sync.mergeItems(data.items as SyncItem[], itemsRef.current as SyncItem[]) as CanvasItem[]);
    }
    // Frame 不参与元素版本号：本地没有未同步的 Frame 改动时以服务端为准。
    // 改造前 Frame 只存在本机：首次加载若服务端为空且本地有旧 Frame，一次性传上去（按画板记标记）。
    if (!sync.isPending("frames")) {
      const serverFrames = (data.canvas.frames ?? []) as PageFrame[];
      const refFrames = framesByCanvasRef.current[id] ?? [];
      // 首次加载时 state 里的 Frame 可能还没从 localStorage 恢复，直接读存储兜底，避免把旧 Frame 误判成"空"。
      const localFrames = refFrames.length ? refFrames : readStoredFrames(id);
      const migratedKey = `artdatabase:frames-migrated:v1:${id}`;
      let migrated = false;
      try { migrated = Boolean(window.localStorage.getItem(migratedKey)); } catch { migrated = false; }
      if (!migrated && !readOnly && !serverFrames.length && localFrames.length) {
        sync.markFrames(localFrames);
        try { window.localStorage.setItem(migratedKey, "1"); } catch { /* ignore */ }
      } else {
        setFramesByCanvas((current) => ({ ...current, [id]: sync.mergeFrames(serverFrames, localFrames) as PageFrame[] }));
        try { window.localStorage.setItem(migratedKey, "1"); } catch { /* ignore */ }
      }
    }
    setLoading(false);
  }

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(frameStorageKey);
      if (stored) setFramesByCanvas(JSON.parse(stored) as Record<string, PageFrame[]>);
      else {
        const legacy = window.localStorage.getItem(legacyFrameStorageKey);
        if (legacy) {
          const legacySettings = JSON.parse(legacy) as Record<string, LegacyFrameSettings>;
          const migrated = Object.fromEntries(Object.entries(legacySettings).map(([id, settings]) => [id, [{ ...defaultFrame(id), ...settings }]]));
          setFramesByCanvas(migrated);
          window.localStorage.setItem(frameStorageKey, JSON.stringify(migrated));
        } else setFramesByCanvas({});
      }
    } catch { setFramesByCanvas({}); }
  }, [frameStorageKey, legacyFrameStorageKey]);

  // 全屏专注时锁定页面滚动（与维度预览专注模式一致）
  useEffect(() => {
    document.body.classList.toggle("board-focus-active", focusMode);
    return () => document.body.classList.remove("board-focus-active");
  }, [focusMode]);

  // 旧数据一次性迁移：把旧的“相对 Frame”坐标换算为自由画布绝对坐标，并标记 parentFrameId。
  // 另：始终按“真实几何与 Frame 相交”归一化元素的归属（跟随 Frame 位移/删除）。
  useEffect(() => {
    if (readOnly) return; // 游客只读：不做 Frame 归属归一化（会写回服务端），仅按现有坐标展示
    if (!canvasId || !items.length || !frames.length) return;
    const frameIndex = Object.fromEntries(frames.map((frame) => [frame.id, frame]));
    const changedIds = new Set<string>();
    let next = items;
    let migrated = false;
    try { migrated = Boolean(window.localStorage.getItem(migratedKey)); } catch { migrated = false; }
    if (!migrated) {
      let itemFrameMap: Record<string, string> = {};
      try { itemFrameMap = JSON.parse(window.localStorage.getItem(itemFrameStorageKey) ?? "{}") as Record<string, string>; } catch { itemFrameMap = {}; }
      next = items.map((item) => {
        const frameId = itemFrameMap[item.id];
        const frame = frameId ? frameIndex[frameId] : undefined;
        if (item.type !== "image" || !frame) return item;
        changedIds.add(item.id);
        return { ...item, x: frame.x + item.x, y: frame.y + item.y, parentFrameId: frame.id };
      });
      try { window.localStorage.setItem(migratedKey, "1"); } catch { /* ignore */ }
    }
    let normalized = next;
    const normalizedNext = next.map((item) => {
      const frameId = itemFrameId(item);
      if (item.parentFrameId !== frameId) { changedIds.add(item.id); return { ...item, parentFrameId: frameId }; }
      return item;
    });
    if (normalizedNext !== next) normalized = normalizedNext;
    if (!changedIds.size) return;
    setItems(normalized);
    void (async () => {
      try {
        const pending = normalized.filter((item) => changedIds.has(item.id));
        await submitCanvasOps(pending.map((item) => ({ op: "update" as const, item })));
      } catch { /* 归一化失败可忽略，下次加载仍会重试 */ }
    })();
  }, [canvasId, items.length, frames.length, readOnly]);

  useEffect(() => { void loadCanvases().catch((error) => { onMessage(error instanceof Error ? error.message : "Page 载入失败"); setLoading(false); }); }, [projectId]);

  useEffect(() => {
    clearFrameSelection(); selectItems([]); setMarkupHidden(false); setEditingTextId(null); setDrawPreview(null); setFrameDraft(null); setFrameMode(false); setFrameDragId(null); frameDrawRef.current = null;
    undoStack.current = []; // 撤销栈只在当前 Page 内有效
    // 先恢复上次没传完的本地草稿（断网/刷新不丢），再拉服务器快照做合并；游客只读时不读写草稿。
    if (!readOnly) {
      const draft = sync.restoreDraft();
      if (draft.frames) setFramesByCanvas((current) => ({ ...current, [canvasId]: draft.frames as PageFrame[] }));
      if (draft.items.length || draft.deleted.length) {
        setItems((current) => {
          const deleted = new Set(draft.deleted);
          const byId = new Map(draft.items.map((item) => [item.id, item as unknown as CanvasItem]));
          const kept = current.filter((item) => !deleted.has(item.id)).map((item) => byId.get(item.id) ?? item);
          const existing = new Set(kept.map((item) => item.id));
          return [...kept, ...[...byId.values()].filter((item) => !existing.has(item.id))];
        });
      }
      if (draft.items.length || draft.deleted.length || draft.frames) void sync.flush();
    }
    void loadCanvas(canvasId).catch((error) => onMessage(error instanceof Error ? error.message : "Page 载入失败"));
  }, [canvasId, readOnly]);

  // 删除画板 Page 的 5 秒撤销窗口倒计时
  useEffect(() => {
    if (!pendingCanvasDeletion) return;
    const token = pendingCanvasDeletion.token;
    const interval = window.setInterval(() => {
      setPendingCanvasDeletion((current) => current?.token === token
        ? { ...current, seconds: Math.max(1, current.seconds - 1) }
        : current);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [pendingCanvasDeletion?.token]);

  // 组件卸载时仍要兑现删除，不能让撤销窗口把删除吞掉
  useEffect(() => () => {
    if (canvasDeleteTimer.current === null) return;
    window.clearTimeout(canvasDeleteTimer.current);
    canvasDeleteTimer.current = null;
    const pending = pendingCanvasDeletionRef.current;
    if (pending) void json(`/api/canvases?id=${encodeURIComponent(pending.canvas.id)}`, { method: "DELETE" });
  }, [projectId]);

  // 拉取时机：进入页面 / 切回标签 / 窗口聚焦时拉一次，停留期间 30 秒兜底；有未同步改动时不覆盖本地。
  useEffect(() => {
    if (!canvasId) return;
    const refresh = () => {
      if (interaction.current || panRef.current || frameMoveRef.current || frameResizeRef.current || drawRef.current || frameDrawRef.current || batchRef.current || sync.hasPending()) return;
      void loadCanvas(canvasId, true).catch(() => undefined);
    };
    const timer = window.setInterval(refresh, 30000);
    const onVisibility = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", refresh);
    };
  }, [canvasId]);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const refs = frames.length ? frames : (items.length ? [{ x: Math.min(...items.map((i) => i.x)), y: Math.min(...items.map((i) => i.y)), width: Math.max(...items.map((i) => i.x + i.width)) - Math.min(...items.map((i) => i.x)), height: Math.max(...items.map((i) => i.y + i.height)) - Math.min(...items.map((i) => i.y)) }] : []);
    if (!refs.length) return;
    const left = Math.min(...refs.map((frame) => frame.x));
    const top = Math.min(...refs.map((frame) => frame.y));
    const right = Math.max(...refs.map((frame) => frame.x + frame.width));
    const bottom = Math.max(...refs.map((frame) => frame.y + frame.height));
    const fittedZoom = Math.max(MIN_ZOOM, Math.min(INITIAL_ZOOM, (element.clientWidth - 120) / Math.max(1, right - left), (element.clientHeight - 120) / Math.max(1, bottom - top)));
    setView({ zoom: fittedZoom, x: (element.clientWidth - (right - left) * fittedZoom) / 2 - left * fittedZoom, y: (element.clientHeight - (bottom - top) * fittedZoom) / 2 - top * fittedZoom });
  }, [canvas?.id]);

  useEffect(() => {
    const editable = (target: EventTarget | null) => target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable);
    const toolByKey: Record<string, Tool> = { v: "pointer", t: "text", r: "rect", o: "ellipse" };
    const down = (event: globalThis.KeyboardEvent) => {
      if (event.code === "Space" && !editable(event.target)) { event.preventDefault(); setSpaceHeld(true); }
      if (readOnly) {
        if (event.key === "Escape") { setFrameMenu(null); setItemMenu(null); }
        return;
      }
      // Ctrl/Cmd+Z：撤销最近一次移动（元素 / Frame / 整组移动）；输入框内保留浏览器原生撤销
      if (!event.isComposing && !event.altKey && (event.ctrlKey || event.metaKey) && !event.shiftKey && event.code === "KeyZ" && !editable(event.target)) {
        // 拖动过程中不撤销历史操作；弹窗打开时把快捷键让给浮层（如撤销待替换图片）
        if (!undoStack.current.length || interaction.current || frameMoveRef.current || hasBlockingOverlay()) return;
        event.preventDefault();
        undoRef.current();
        return;
      }
      if (event.key === "Escape") { setFrameMenu(null); setItemMenu(null); if (drawRef.current) drawRef.current = null; setDrawPreview(null); frameDrawRef.current = null; setFrameDraft(null); setFrameMode(false); setTool("pointer"); }
      if (event.key === "Delete" || event.key === "Backspace") {
        if (editable(event.target)) return;
        if (!selectedItemIds.length && !selectedFrameIds.length) return;
        event.preventDefault();
        if (selectedItemIds.length) void deleteCanvasItems(selectedItemIds);
        if (selectedFrameIds.length) requestFrameDeletionMany(selectedFrameIds);
      }
      if (!editable(event.target)) {
        const tool = toolByKey[event.key.toLowerCase()];
        if (tool) { setTool(tool); setFrameMode(false); setFrameDraft(null); if (tool !== "pointer") setMarkupHidden(false); }
      }
    };
    const up = (event: globalThis.KeyboardEvent) => { if (event.code === "Space") setSpaceHeld(false); };
    window.addEventListener("keydown", down); window.addEventListener("keyup", up);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); };
  }, [selectedItemIds, selectedFrameIds, readOnly]);

  // Esc 退出专注模式：文本编辑与 Frame/Page 重命名输入框先由自身处理，弹窗打开时让浮层优先
  useEffect(() => {
    if (!focusMode) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches("textarea"))) return;
      if (editingFrameId || editingPageId || editingTextId) return;
      if (hasOpenOverlay()) return;
      setFocusMode(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusMode, editingFrameId, editingPageId, editingTextId]);

  useEffect(() => {
    if (!frameMenu && !itemMenu) return;
    const close = () => { setFrameMenu(null); setItemMenu(null); };
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    return () => { window.removeEventListener("click", close); window.removeEventListener("blur", close); };
  }, [frameMenu, itemMenu]);

  useViewportGestures(viewportRef, canvas?.id, {
    onPan: (dx, dy) => setView((current) => ({ ...current, x: current.x - dx, y: current.y - dy })),
    onZoom: (factor, clientX, clientY) => {
      const rect = viewportRef.current?.getBoundingClientRect();
      if (!rect) return;
      const cursorX = clientX - rect.left;
      const cursorY = clientY - rect.top;
      setView((current) => {
        const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, current.zoom * factor));
        const ratio = nextZoom / current.zoom;
        return { zoom: nextZoom, x: cursorX - (cursorX - current.x) * ratio, y: cursorY - (cursorY - current.y) * ratio };
      });
    },
  });

  async function createCanvas() {
    if (readOnly) return;
    const name = `Page ${canvases.length + 1}`;
    try {
      const data = await json<{ canvas: CanvasSummary }>("/api/canvases", { method: "POST", body: JSON.stringify({ projectId, name }) });
      await loadCanvases(data.canvas.id);
      onMessage("Page 已创建，双击名称可以修改");
    } catch (error) { onMessage(error instanceof Error ? error.message : "创建失败"); }
  }

  // ---- “新建 Frame”：点击按钮进入创建态，按住左键拖动出自定义大小/位置的 Frame（不再固定默认尺寸） ----
  function startFrameCreateMode() {
    if (readOnly) return;
    if (!canvasId) return;
    if (frameMode) { setFrameMode(false); setFrameDraft(null); return; }
    setTool("pointer");
    selectItems([]); clearFrameSelection();
    setFrameMode(true);
    onMessage("在画布上按住左键拖动，松手创建自定义大小的 Frame（Esc 或再次点击按钮取消）");
  }
  function beginFrameDraw(event: PointerEvent<HTMLDivElement>) {
    if (readOnly) return;
    if (event.button !== 0) return;
    event.preventDefault();
    const raw = toCanvas(event.clientX, event.clientY);
    const point = { x: Math.round(raw.x), y: Math.round(raw.y) }; // 对齐像素网格
    frameDrawRef.current = { pointerId: event.pointerId, start: point, clientX: event.clientX, clientY: event.clientY };
    setFrameDraft({ start: point, current: point });
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveFrameDraw(event: PointerEvent<HTMLDivElement>) {
    const active = frameDrawRef.current; if (!active || active.pointerId !== event.pointerId) return;
    const raw = toCanvas(event.clientX, event.clientY);
    const point = { x: Math.round(raw.x), y: Math.round(raw.y) }; // 对齐像素网格
    setFrameDraft({ start: active.start, current: point });
  }
  function endFrameDraw(event: PointerEvent<HTMLDivElement>) {
    const active = frameDrawRef.current; if (!active || active.pointerId !== event.pointerId) return;
    frameDrawRef.current = null; setFrameDraft(null);
    // 几乎没拖动（误点）视为取消，仍停留在创建态可重新拖动
    if (Math.abs(event.clientX - active.clientX) < 4 && Math.abs(event.clientY - active.clientY) < 4) return;
    commitDrawnFrame(active.start, toCanvas(event.clientX, event.clientY));
    setFrameMode(false); // 创建完成自动回到指针工具
  }
  function commitDrawnFrame(start: Point, end: Point) {
    if (!canvasId) return;
    // 坐标与尺寸自动取整，对齐像素网格
    const left = Math.round(Math.min(start.x, end.x)); const top = Math.round(Math.min(start.y, end.y));
    const right = Math.round(Math.max(start.x, end.x)); const bottom = Math.round(Math.max(start.y, end.y));
    const width = right - left; const height = bottom - top;
    if (!(width > 0) || !(height > 0)) return;
    const frame: PageFrame = { id: `frame-${newSyncId()}`, name: `Frame ${frames.length + 1}`, x: left, y: top, width, height };
    persistFrames({ ...framesByCanvas, [canvasId]: [...frames, frame] });
    selectFrames([frame.id], frame.id);
    onMessage(`${frame.name} 已创建，把素材拖进去即可归属该 Frame`);
  }

  async function renameCanvas(id: string, currentName: string, nextName: string) {
    const name = nextName.trim(); setEditingPageId(null);
    if (!name || name === currentName) return;
    try {
      await json("/api/canvases", { method: "PATCH", body: JSON.stringify({ id, name }) });
      await Promise.all([loadCanvases(id), loadCanvas(id)]); onMessage("Page 名称已保存");
    } catch (error) { onMessage(error instanceof Error ? error.message : "保存失败"); }
  }

  /** 删除画板 Page：立即隐藏并切到相邻 Page，5 秒撤销窗口结束后才提交服务端删除。 */
  function deleteCanvas() {
    if (readOnly || !canvas || pendingCanvasDeletion) return;
    const target = canvases.find((entry) => entry.id === canvas.id);
    if (!target) return;
    const index = canvases.findIndex((entry) => entry.id === target.id);
    const remaining = canvases.filter((entry) => entry.id !== target.id);
    const nextId = remaining[Math.min(index, remaining.length - 1)]?.id || "";
    pendingCanvasIds.current.add(target.id);
    setCanvases(remaining);
    setCanvasId(nextId);
    setCanvas(null); setItems([]); clearFrameSelection(); setFrameMenu(null); setItemMenu(null);
    const pending = {
      token: `canvas:${target.id}:${Date.now()}`,
      canvas: target,
      index: index >= 0 ? index : 0,
      seconds: 5,
    };
    setPendingCanvasDeletion(pending);
    canvasDeleteTimer.current = window.setTimeout(() => {
      canvasDeleteTimer.current = null;
      setPendingCanvasDeletion(null);
      void commitCanvasDeletion(pending);
    }, 5000);
  }

  async function commitCanvasDeletion(pending: NonNullable<typeof pendingCanvasDeletion>) {
    try {
      await json(`/api/canvases?id=${encodeURIComponent(pending.canvas.id)}`, { method: "DELETE" });
      pendingCanvasIds.current.delete(pending.canvas.id);
      await loadCanvases();
      onMessage(`Page“${pending.canvas.name}”已删除`);
    } catch (error) {
      pendingCanvasIds.current.delete(pending.canvas.id);
      setCanvases((current) => {
        if (current.some((entry) => entry.id === pending.canvas.id)) return current;
        const next = [...current];
        next.splice(Math.min(pending.index, next.length), 0, pending.canvas);
        return next;
      });
      onMessage(error instanceof Error ? error.message : "删除 Page 失败");
    } finally {
      setPendingCanvasDeletion((current) => current?.token === pending.token ? null : current);
    }
  }

  function undoCanvasDeletion() {
    const pending = pendingCanvasDeletion;
    if (!pending) return;
    if (canvasDeleteTimer.current !== null) {
      window.clearTimeout(canvasDeleteTimer.current);
      canvasDeleteTimer.current = null;
    }
    pendingCanvasIds.current.delete(pending.canvas.id);
    setCanvases((current) => {
      if (current.some((entry) => entry.id === pending.canvas.id)) return current;
      const next = [...current];
      next.splice(Math.min(pending.index, next.length), 0, pending.canvas);
      return next;
    });
    setCanvasId(pending.canvas.id);
    setPendingCanvasDeletion(null);
    onMessage("已撤销删除");
  }

  function startPageRename(entry: CanvasSummary) { if (readOnly) return; setEditingPageId(entry.id); setPageNameDraft(entry.name); }
  function handlePageNameKeyDown(event: KeyboardEvent<HTMLInputElement>, entry: CanvasSummary) {
    if (event.key === "Enter") event.currentTarget.blur();
    if (event.key === "Escape") { setEditingPageId(null); setPageNameDraft(entry.name); }
  }
  function startFrameNameEdit(frame: PageFrame) { if (readOnly) return; setFrameNameDraft(frame.name); setEditingFrameId(frame.id); }
  function finishFrameNameEdit(frame: PageFrame) {
    const name = frameNameDraft.trim();
    if (name && name !== frame.name) updateFrame(frame.id, { name });
    setEditingFrameId(null);
  }

  function handleFontSizeChange(value: number) {
    const v = Math.max(8, Math.min(120, Math.round(value) || 8));
    setFontSize(v);
    if (!selectedItemId) return;
    const item = items.find((entry) => entry.id === selectedItemId);
    if (item?.type === "text" && item.payload && "fontSize" in item.payload) {
      void updateSelected({ payload: { ...item.payload, fontSize: v } });
    }
  }

  // 选中文本元素时，工具条字号输入跟随其当前字号。
  useEffect(() => {
    const item = items.find((entry) => entry.id === selectedItemId);
    if (item?.type === "text" && item.payload && "fontSize" in item.payload) setFontSize(item.payload.fontSize);
  }, [selectedItemId]);

  function isPanGesture(event: PointerEvent<Element>) {
    return event.button === 1 || (event.button === 0 && spaceHeld);
  }

  // ---- 视图平移与框选 ----
  function startPan(event: PointerEvent<HTMLDivElement>) {
    // 游客只读：只允许空格/中键平移，不进入框选
    if (readOnly && !(event.button === 1 || (event.button === 0 && spaceHeld))) return;
    if (event.button === 0 && !spaceHeld) {
      const rect = event.currentTarget.getBoundingClientRect();
      const next = {
        pointerId: event.pointerId,
        startX: event.clientX - rect.left, startY: event.clientY - rect.top,
        currentX: event.clientX - rect.left, currentY: event.clientY - rect.top,
        preservedItemIds: event.shiftKey ? selectedItemIds : [],
        preservedFrameIds: event.shiftKey ? selectedFrameIds : [],
      };
      marqueeRef.current = next; setMarquee(next);
      if (!event.shiftKey) { selectItems([]); clearFrameSelection(); }
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (event.button !== 1 && !(event.button === 0 && spaceHeld)) return;
    event.preventDefault();
    panRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, originX: view.x, originY: view.y };
    event.currentTarget.setPointerCapture(event.pointerId); setPanning(true);
  }
  function movePan(event: PointerEvent<HTMLDivElement>) {
    const selection = marqueeRef.current;
    if (selection?.pointerId === event.pointerId) {
      const rect = event.currentTarget.getBoundingClientRect();
      const currentX = event.clientX - rect.left; const currentY = event.clientY - rect.top;
      const next = { ...selection, currentX, currentY }; marqueeRef.current = next; setMarquee(next);
      const left = (Math.min(next.startX, currentX) - view.x) / view.zoom;
      const right = (Math.max(next.startX, currentX) - view.x) / view.zoom;
      const top = (Math.min(next.startY, currentY) - view.y) / view.zoom;
      const bottom = (Math.max(next.startY, currentY) - view.y) / view.zoom;
      const selectable = markupHidden ? imageItems : items;
      const hitItemIds = selectable.filter((item) => item.x + item.width >= left && item.x <= right && item.y + item.height >= top && item.y <= bottom).map((item) => item.id);
      const hitFrameIds = frames.filter((entry) => entry.x + entry.width >= left && entry.x <= right && entry.y + entry.height >= top && entry.y <= bottom).map((entry) => entry.id);
      // 框选支持图片/标记与 Frame 混合多选：矩形内的素材元素与 Frame 一并选中
      if (hitItemIds.length || hitFrameIds.length || next.preservedItemIds.length || next.preservedFrameIds.length) {
        selectMixed([...next.preservedItemIds, ...hitItemIds], [...next.preservedFrameIds, ...hitFrameIds]);
      } else {
        selectItems([]); clearFrameSelection();
      }
      return;
    }
    const active = panRef.current; if (!active || active.pointerId !== event.pointerId) return;
    setView((current) => ({ ...current, x: active.originX + event.clientX - active.startX, y: active.originY + event.clientY - active.startY }));
  }
  function endPan(event: PointerEvent<HTMLDivElement>) {
    if (marqueeRef.current?.pointerId === event.pointerId) { marqueeRef.current = null; setMarquee(null); }
    if (panRef.current?.pointerId === event.pointerId) { panRef.current = null; setPanning(false); }
  }

  // ---- Frame 移动 / 缩放 ----
  /** 按“拖动起点坐标 + 绝对位移”移动元素，避免在当前位置上重复叠加位移导致漂移。 */
  function shiftFrameItems(itemStarts: Record<string, { x: number; y: number }>, deltaX: number, deltaY: number) {
    const ids = Object.keys(itemStarts);
    if (!ids.length) return;
    const startOf = (id: string) => itemStarts[id];
    setItems((current) => current.map((item) => {
      const start = startOf(item.id);
      if (!start) return item;
      return { ...item, x: start.x + deltaX, y: start.y + deltaY };
    }));
  }
  async function persistFrameItems(frameId: string, itemStarts: Record<string, { x: number; y: number }>) {
    if (!canvas) return;
    const ids = Object.keys(itemStarts);
    if (!ids.length) return;
    const set = new Set(ids);
    const frameItems = items.filter((item) => set.has(item.id));
    const toPersist = frameItems.map((item) => item.parentFrameId === frameId ? item : { ...item, parentFrameId: frameId });
    setItems((current) => current.map((item) => set.has(item.id) && item.parentFrameId !== frameId ? { ...item, parentFrameId: frameId } : item));
    savingRef.current += 1;
    try {
      await submitCanvasOps(toPersist.map((item) => ({ op: "update" as const, item })));
    } catch (error) { onMessage(error instanceof Error ? error.message : "布局保存失败"); }
    finally { savingRef.current -= 1; }
  }
  /** 多 Frame 整体拖动落点：按最终位置逐个保存被移动的元素（各自所属 Frame 不变，不做重归属） */
  async function persistMovedFrameItems(active: FrameMoveState) {
    if (!canvas) return;
    const ids = new Set(Object.keys(active.itemStarts));
    if (!ids.size) return;
    const moved = items.filter((item) => ids.has(item.id));
    if (!moved.length) return;
    savingRef.current += 1;
    try {
      await submitCanvasOps(moved.map((item) => ({ op: "update" as const, item })));
    } catch (error) { onMessage(error instanceof Error ? error.message : "布局保存失败"); }
    finally { savingRef.current -= 1; }
  }

  function startFrameMove(event: PointerEvent<HTMLElement>, frame: PageFrame) {
    if (readOnly) return;
    if (isPanGesture(event)) return;
    event.stopPropagation();
    // Shift + 点击：增删 Frame 多选（不启动拖动；保留已选的素材元素，可继续 Shift 点素材构成混合选择）
    if (event.shiftKey) {
      const current = selectedFrameIds;
      const ids = current.includes(frame.id) ? current.filter((id) => id !== frame.id) : [...current, frame.id];
      setSelectedFrameIds(ids); setSelectedFrameId(ids.at(-1) ?? null);
      return;
    }
    // 与图片一致：未选中的 Frame 在按下瞬间先选中，随后即可直接拖动
    const inSelection = selectedFrameIds.includes(frame.id);
    if (!inSelection) selectFrames([frame.id], frame.id);
    if (event.button !== 0 || spaceHeld || editingFrameId === frame.id) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    // group = 多 Frame，或 Frame 与素材元素混合选中 → 整组拖动（不吸附）；单选 Frame 走原吸附路径
    const group = inSelection && (selectedFrameIds.length > 1 || selectedItemIds.length > 0);
    const frameIds = inSelection ? [...selectedFrameIds] : [frame.id];
    const frameStarts = Object.fromEntries(frames.filter((entry) => frameIds.includes(entry.id)).map((entry) => [entry.id, { x: entry.x, y: entry.y }]));
    // 拖动开始即锁定跟随元素起点：group 锁定选中的素材元素 + Frame 内部元素；单选沿用“真实几何相交”锁定
    const lockedItems = group
      ? items.filter((item) => selectedItemIds.includes(item.id) || (item.parentFrameId && frameIds.includes(item.parentFrameId)))
      : items.filter((item) => item.parentFrameId === frame.id || itemFrameId(item) === frame.id);
    const itemStarts = Object.fromEntries(lockedItems.map((item) => [item.id, { x: item.x, y: item.y }]));
    const frameSnapshots = frames.filter((entry) => frameIds.includes(entry.id)).map((entry) => ({ ...entry }));
    const itemSnapshots = Object.fromEntries(lockedItems.map((item) => [item.id, { ...item }]));
    frameMoveRef.current = { pointerId: event.pointerId, frameIds, startX: event.clientX, startY: event.clientY, frameStarts, frameSnapshots, itemStarts, itemSnapshots, group };
    setFrameDragId(frame.id);
  }
  function moveFrame(event: PointerEvent<HTMLElement>) {
    const active = frameMoveRef.current; if (!active || active.pointerId !== event.pointerId) return;
    const dx = (event.clientX - active.startX) / view.zoom; const dy = (event.clientY - active.startY) / view.zoom;
    // 整组拖动（多 Frame / 混合选择）：统一平移选中 Frame 并同步选中元素与 Frame 内部元素（不参与吸附）
    if (active.group) {
      persistFrames({ ...framesByCanvas, [canvasId]: frames.map((entry) => active.frameStarts[entry.id] ? { ...entry, x: active.frameStarts[entry.id].x + dx, y: active.frameStarts[entry.id].y + dy } : entry) });
      shiftFrameItems(active.itemStarts, dx, dy);
      return;
    }
    const frameId = active.frameIds[0];
    const frame = frames.find((entry) => entry.id === frameId); if (!frame) return;
    const origin = active.frameStarts[frameId];
    let x = origin.x + dx; let y = origin.y + dy;
    const targets = frames.filter((entry) => entry.id !== frameId);
    const threshold = SNAP_DISTANCE_PX / view.zoom;
    const snapX = event.altKey ? null : nearestSnap([x, x + frame.width / 2, x + frame.width], targets.flatMap((entry) => [entry.x, entry.x + entry.width / 2, entry.x + entry.width]), threshold);
    const snapY = event.altKey ? null : nearestSnap([y, y + frame.height / 2, y + frame.height], targets.flatMap((entry) => [entry.y, entry.y + entry.height / 2, entry.y + entry.height]), threshold);
    if (snapX) x += snapX.delta; if (snapY) y += snapY.delta;
    setSnapGuides({ vertical: snapX ? [snapX.guide] : [], horizontal: snapY ? [snapY.guide] : [] });
    updateFrame(frameId, { x, y });
    if (x !== origin.x || y !== origin.y) shiftFrameItems(active.itemStarts, x - origin.x, y - origin.y);
  }
  function endFrameMove(event: PointerEvent<HTMLElement>) {
    const active = frameMoveRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    frameMoveRef.current = null; setSnapGuides({ vertical: [], horizontal: [] }); setFrameDragId(null);
    // 纯点击（几乎无位移）只负责选中，不落盘
    const dragged = Math.abs(event.clientX - active.startX) > 1 || Math.abs(event.clientY - active.startY) > 1;
    if (!dragged) return;
    const frameSnapshots = active.frameSnapshots.filter((frame) => {
      const current = frames.find((entry) => entry.id === frame.id);
      return current ? current.x !== frame.x || current.y !== frame.y : false;
    });
    const itemSnapshots = collectItemUndoSnapshots(active.itemSnapshots);
    if (frameSnapshots.length || itemSnapshots.length) pushUndo({ kind: "move", canvasId, frameSnapshots, itemSnapshots });
    if (active.group) { void persistMovedFrameItems(active); return; }
    void persistFrameItems(active.frameIds[0], active.itemStarts);
  }

  function frameContentBounds() {
    // Frame 无最小大小限制（可缩到 1×1），也不随内容撑大；图片可溢出显示。
    return { width: MIN_FRAME_WIDTH, height: MIN_FRAME_HEIGHT };
  }
  function startFrameResize(event: PointerEvent<HTMLButtonElement>, frame: PageFrame, direction: ResizeDirection) {
    if (readOnly) return;
    if (isPanGesture(event)) return;
    event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId);
    selectFrames([frame.id], frame.id);
    frameResizeRef.current = { pointerId: event.pointerId, frameId: frame.id, direction, startX: event.clientX, startY: event.clientY, frame };
    setFrameDragId(frame.id);
  }
  function moveFrameResize(event: PointerEvent<HTMLButtonElement>) {
    const active = frameResizeRef.current; if (!active || active.pointerId !== event.pointerId) return;
    const dx = (event.clientX - active.startX) / view.zoom; const dy = (event.clientY - active.startY) / view.zoom;
    const bounds = frameContentBounds(); let { x, y, width, height } = active.frame;
    if (active.direction.includes("e")) width = Math.max(bounds.width, Math.round(active.frame.width + dx));
    if (active.direction.includes("s")) height = Math.max(bounds.height, Math.round(active.frame.height + dy));
    if (active.direction.includes("w")) { width = Math.max(bounds.width, Math.round(active.frame.width - dx)); x = active.frame.x + active.frame.width - width; }
    if (active.direction.includes("n")) { height = Math.max(bounds.height, Math.round(active.frame.height - dy)); y = active.frame.y + active.frame.height - height; }
    updateFrame(active.frameId, { x, y, width, height });
  }
  function endFrameResize(event: PointerEvent<HTMLButtonElement>) { if (frameResizeRef.current?.pointerId === event.pointerId) { frameResizeRef.current = null; setFrameDragId(null); } }

  function openFrameMenu(event: MouseEvent<HTMLDivElement>, frame: PageFrame) {
    if (readOnly) return;
    event.preventDefault(); event.stopPropagation();
    selectFrames([frame.id], frame.id);
    setItemMenu(null);
    setFrameMenu({ frameId: frame.id, x: event.clientX, y: event.clientY });
  }

  function openItemMenu(event: MouseEvent<HTMLElement>, item: CanvasItem) {
    if (readOnly) return;
    event.preventDefault(); event.stopPropagation();
    clearFrameSelection();
    if (!selectedItemIds.includes(item.id)) selectItems([item.id], item.id);
    setFrameMenu(null);
    setItemMenu({ itemId: item.id, x: event.clientX, y: event.clientY });
  }

  /** 请求删除一批 Frame：直接删除，Ctrl+Z 可撤销恢复（含其中的素材布局）。 */
  function requestFrameDeletionMany(frameIds: string[]) {
    const ids = frameIds.filter((id) => frames.some((entry) => entry.id === id));
    if (!ids.length) return;
    setFrameMenu(null);
    void deleteFrames(ids);
  }
  function requestFrameDeletion(frameId: string) { requestFrameDeletionMany([frameId]); }

  async function deleteFrames(frameIds: string[]) {
    if (!canvasId || !canvas) return;
    const set = new Set(frameIds);
    const targetFrames = frames.filter((entry) => set.has(entry.id));
    if (!targetFrames.length) return;
    const frameItems = items.filter((item) => item.parentFrameId && set.has(item.parentFrameId));
    savingRef.current += 1;
    try {
      if (frameItems.length) await submitCanvasOps(frameItems.map((item) => ({ op: "delete" as const, id: item.id })));
      const removedIds = new Set(frameItems.map((item) => item.id));
      const nextFrames = { ...framesByCanvas, [canvasId]: frames.filter((entry) => !set.has(entry.id)) };
      framesByCanvasRef.current = nextFrames;
      itemsRef.current = itemsRef.current.filter((item) => !removedIds.has(item.id));
      persistFrames(nextFrames);
      setItems((current) => current.filter((item) => !removedIds.has(item.id)));
      clearFrameSelection(); selectItems([]); setFrameMenu(null);
      // 删除本身也进撤销栈：Ctrl+Z 恢复被删的 Frame 与其中的素材布局
      pushUndo({ kind: "delete", canvasId, frameSnapshots: targetFrames, itemSnapshots: frameItems });
      if (frameItems.length) await loadCanvases(canvasId);
      onMessage(targetFrames.length === 1
        ? (frameItems.length ? `Frame 已删除，${frameItems.length} 个素材仍保留在项目素材中` : "空 Frame 已删除")
        : `已删除 ${targetFrames.length} 个 Frame，其中 ${frameItems.length} 个素材的画板布局一并移除（素材原文件仍保留）`);
    } catch (error) {
      setFrameMenu(null);
      onMessage(error instanceof Error ? error.message : "删除 Frame 失败");
    } finally { savingRef.current -= 1; }
  }
  /** 删除当前选中的 Frame（底部工具条按钮） */
  function deleteSelectedFrames() { if (selectedFrameIds.length) requestFrameDeletionMany(selectedFrameIds); }
  /** 删除当前混合选中的素材元素与 Frame（底部工具条按钮） */
  function deleteMixedSelection() {
    if (selectedItemIds.length) void deleteCanvasItems(selectedItemIds);
    if (selectedFrameIds.length) requestFrameDeletionMany(selectedFrameIds);
  }

  /** 素材元素 + Frame 混合整体拖动：锁定全部选中 Frame、选中的素材元素及 Frame 内部元素 */
  function startMixedDrag(event: PointerEvent<HTMLElement>) {
    if (readOnly) return;
    const frameIds = [...selectedFrameIds];
    const frameStarts = Object.fromEntries(frames.filter((entry) => frameIds.includes(entry.id)).map((entry) => [entry.id, { x: entry.x, y: entry.y }]));
    const internalIds = new Set(items.filter((item) => item.parentFrameId && frameIds.includes(item.parentFrameId)).map((item) => item.id));
    const itemIds = [...new Set([...selectedItemIds, ...internalIds])];
    const itemStarts = Object.fromEntries(items.filter((entry) => itemIds.includes(entry.id)).map((entry) => [entry.id, { x: entry.x, y: entry.y }]));
    const frameSnapshots = frames.filter((entry) => frameIds.includes(entry.id)).map((entry) => ({ ...entry }));
    const itemSnapshots = Object.fromEntries(items.filter((entry) => itemIds.includes(entry.id)).map((entry) => [entry.id, { ...entry }]));
    frameMoveRef.current = { pointerId: event.pointerId, frameIds, startX: event.clientX, startY: event.clientY, frameStarts, frameSnapshots, itemStarts, itemSnapshots, group: true };
    setFrameDragId(null); // 从素材元素发起的混合拖动：不在某个 Frame 标题上显示尺寸
  }

  // ---- 图片元素移动 / 缩放 ----
  function startInteraction(event: PointerEvent<HTMLElement>, item: CanvasItem, mode: "move" | "resize", direction: ResizeDirection = "se") {
    if (readOnly) return;
    if (isPanGesture(event)) return;
    event.stopPropagation();
    if (event.button !== 0) return;
    let movingIds: string[];
    if (mode === "resize") {
      movingIds = [item.id]; selectItems(movingIds, item.id); clearFrameSelection();
    } else if (event.shiftKey) {
      if (selectedItemIds.includes(item.id)) { selectItems(selectedItemIds.filter((id) => id !== item.id)); return; }
      movingIds = [...selectedItemIds, item.id]; selectItems(movingIds, item.id); // 保留 Frame 选择，可构成混合多选
    } else if (selectedItemIds.includes(item.id) && selectedFrameIds.length) {
      // 图片与 Frame 混合选中：拖动任一成员整组移动
      event.currentTarget.setPointerCapture(event.pointerId);
      startMixedDrag(event);
      return;
    } else if (selectedItemIds.includes(item.id)) movingIds = selectedItemIds;
    else { movingIds = [item.id]; selectItems(movingIds, item.id); clearFrameSelection(); }
    event.currentTarget.setPointerCapture(event.pointerId);
    const topZ = Math.max(0, ...imageItems.map((entry) => entry.zIndex));
    const itemSnapshots = Object.fromEntries(items.filter((entry) => movingIds.includes(entry.id)).map((entry) => [entry.id, { ...entry }]));
    interaction.current = { itemId: item.id, pointerId: event.pointerId, mode, direction, startX: event.clientX, startY: event.clientY, x: item.x, y: item.y, width: item.width, height: item.height, itemStarts: Object.fromEntries(items.filter((entry) => movingIds.includes(entry.id)).map((entry) => [entry.id, { x: entry.x, y: entry.y }])), itemSnapshots };
    if (item.zIndex < topZ) setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, zIndex: topZ + 1 } : entry));
  }
  function moveInteraction(event: PointerEvent<HTMLElement>) {
    if (frameMoveRef.current?.pointerId === event.pointerId) { moveFrame(event); return; } // 混合整体拖动
    const active = interaction.current; if (!active || active.pointerId !== event.pointerId) return;
    let dx = (event.clientX - active.startX) / view.zoom; let dy = (event.clientY - active.startY) / view.zoom;
    const movingIds = Object.keys(active.itemStarts);
    if (active.mode === "move" && movingIds.length) {
      const movingItems = imageItems.filter((item) => movingIds.includes(item.id));
      const startBounds = movingItems.map((item) => {
        const start = active.itemStarts[item.id];
        return { left: start.x, top: start.y, right: start.x + item.width, bottom: start.y + item.height };
      });
      const left = Math.min(...startBounds.map((entry) => entry.left)) + dx; const right = Math.max(...startBounds.map((entry) => entry.right)) + dx;
      const top = Math.min(...startBounds.map((entry) => entry.top)) + dy; const bottom = Math.max(...startBounds.map((entry) => entry.bottom)) + dy;
      const otherBounds = imageItems.filter((item) => !movingIds.includes(item.id)).map((item) => ({ left: item.x, top: item.y, right: item.x + item.width, bottom: item.y + item.height }));
      const xTargets = [...frames.flatMap((entry) => [entry.x, entry.x + entry.width / 2, entry.x + entry.width]), ...otherBounds.flatMap((entry) => [entry.left, (entry.left + entry.right) / 2, entry.right])];
      const yTargets = [...frames.flatMap((entry) => [entry.y, entry.y + entry.height / 2, entry.y + entry.height]), ...otherBounds.flatMap((entry) => [entry.top, (entry.top + entry.bottom) / 2, entry.bottom])];
      const threshold = SNAP_DISTANCE_PX / view.zoom;
      const snapX = event.altKey ? null : nearestSnap([left, (left + right) / 2, right], xTargets, threshold);
      const snapY = event.altKey ? null : nearestSnap([top, (top + bottom) / 2, bottom], yTargets, threshold);
      if (snapX) dx += snapX.delta; if (snapY) dy += snapY.delta;
      setSnapGuides({ vertical: snapX ? [snapX.guide] : [], horizontal: snapY ? [snapY.guide] : [] });
    }
    setItems((current) => current.map((item) => {
      if (active.mode === "move") {
        const start = active.itemStarts[item.id]; if (!start) return item;
        return { ...item, x: start.x + dx, y: start.y + dy };
      }
      if (item.id !== active.itemId) return item;
      // 方向感知缩放：四角自由缩放，四边只缩放单轴，锚定对侧
      const dir = active.direction ?? "se";
      let left = active.x; let top = active.y;
      let w = active.width; let h = active.height;
      if (dir.includes("e")) w = active.width + dx;
      if (dir.includes("w")) { w = active.width - dx; left = active.x + dx; }
      if (dir.includes("s")) h = active.height + dy;
      if (dir.includes("n")) { h = active.height - dy; top = active.y + dy; }
      if (w < 2) { w = 2; if (dir.includes("w")) left = active.x + active.width - 2; }
      if (h < 2) { h = 2; if (dir.includes("n")) top = active.y + active.height - 2; }
      return { ...item, x: left, y: top, width: Math.round(w), height: Math.round(h) };
    }));
  }
  async function endInteraction(event: PointerEvent<HTMLElement>) {
    if (frameMoveRef.current?.pointerId === event.pointerId) { endFrameMove(event); return; } // 混合整体拖动落点
    const active = interaction.current; if (!active || active.pointerId !== event.pointerId) return;
    interaction.current = null; setSnapGuides({ vertical: [], horizontal: [] });
    const changedItems = items.filter((entry) => active.mode === "move" ? Boolean(active.itemStarts[entry.id]) : entry.id === active.itemId);
    if (!changedItems.length || !canvas) return;
    // 移动结束后按“与 Frame 是否有交集”重新归属：有交集则跟随该 Frame，否则回到自由画布。
    let updatedItems = changedItems;
    if (active.mode === "move") {
      updatedItems = changedItems.map((item) => {
        const frameId = itemFrameId(item);
        return item.parentFrameId === frameId ? item : { ...item, parentFrameId: frameId };
      });
      if (updatedItems.some((item, index) => item.parentFrameId !== changedItems[index].parentFrameId)) {
        setItems((current) => current.map((entry) => updatedItems.find((u) => u.id === entry.id) ?? entry));
      }
    }
    // 落点立即入栈，保证松手后马上按 Ctrl/Cmd+Z 也能撤销；保存失败时保留本地值，由同步状态提示，不回滚
    const undoSnapshots = active.mode === "move" ? collectItemUndoSnapshots(active.itemSnapshots) : [];
    const undoEntry: BoardUndoEntry | null = undoSnapshots.length ? { kind: "move", canvasId, frameSnapshots: [], itemSnapshots: undoSnapshots } : null;
    if (undoEntry) pushUndo(undoEntry);
    savingRef.current += 1;
    try {
      await submitCanvasOps(updatedItems.map((item) => ({ op: "update" as const, item })));
    } catch (error) {
      onMessage(error instanceof Error ? error.message : "布局保存失败");
    } finally { savingRef.current -= 1; }
  }

  async function updateSelected(changes: Partial<CanvasItem>) {
    if (!selectedItemId || !canvas) return;
    const item = items.find((entry) => entry.id === selectedItemId); if (!item) return;
    const updated = { ...item, ...changes }; setItems((current) => current.map((entry) => entry.id === item.id ? updated : entry));
    try {
      const data = await json<{ revision: number }>("/api/canvas-items", { method: "PATCH", body: JSON.stringify(updated) });
      setCanvas((current) => current ? { ...current, revision: data.revision } : current);
    } catch (error) { onMessage(error instanceof Error ? error.message : "保存失败"); }
  }
  /** 按元素 id 保存（不依赖选中状态）：文本提交等场景使用，避免点击空白退出编辑时选中被框选清空导致丢失。 */
  async function updateItemById(id: string, changes: Partial<CanvasItem>) {
    if (!canvas) return;
    const item = items.find((entry) => entry.id === id); if (!item) return;
    const updated = { ...item, ...changes }; setItems((current) => current.map((entry) => entry.id === id ? updated : entry));
    try {
      const data = await json<{ revision: number }>("/api/canvas-items", { method: "PATCH", body: JSON.stringify(updated) });
      setCanvas((current) => current ? { ...current, revision: data.revision } : current);
    } catch (error) { onMessage(error instanceof Error ? error.message : "保存失败"); }
  }
  async function deleteCanvasItems(itemIds: string[]) {
    if (!canvas) return;
    const uniqueIds = [...new Set(itemIds)];
    const removed = items.filter((item) => uniqueIds.includes(item.id));
    try {
      await submitCanvasOps(uniqueIds.map((id) => ({ op: "delete" as const, id })));
      const removedIds = new Set(uniqueIds);
      itemsRef.current = itemsRef.current.filter((item) => !removedIds.has(item.id));
      setItems((current) => current.filter((item) => !removedIds.has(item.id)));
      selectItems(selectedItemIds.filter((id) => !removedIds.has(id))); setItemMenu(null);
      if (removed.length) pushUndo({ kind: "delete", canvasId, frameSnapshots: [], itemSnapshots: removed });
      onMessage(uniqueIds.some((id) => annotationItems.some((item) => item.id === id)) ? `已删除 ${uniqueIds.length} 个元素` : `已从画板删除 ${uniqueIds.length} 张图片，素材原文件仍保留在项目素材中`);
    } catch (error) { onMessage(error instanceof Error ? error.message : "删除失败"); }
  }

  async function deleteCanvasItem(itemId: string) { await deleteCanvasItems([itemId]); }
  async function deleteSelected() { if (selectedItemIds.length) await deleteCanvasItems(selectedItemIds); }

  // ---- 标记元素：绘制 / 文本 ----
  function beginDraw(event: PointerEvent<HTMLDivElement>) {
    if (readOnly) return;
    if (tool === "text") {
      // 正在编辑文本框时点击空白处：只结束本次编辑（由编辑器 blur 提交），不再新建文本框
      if (editingTextId) return;
      const point = toCanvas(event.clientX, event.clientY);
      void createTextItem(point);
      return;
    }
    if (!drawingTool) return;
    event.preventDefault();
    const point = toCanvas(event.clientX, event.clientY);
    const kind = tool === "pen" ? "freehand" : tool;
    drawRef.current = { pointerId: event.pointerId, tool, start: point, current: point, points: tool === "pen" ? [point] : [] };
    setDrawPreview({ kind: kind as ShapeKind, start: point, current: point, points: tool === "pen" ? [point] : [], stroke: strokeColor, strokeWidth });
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveDraw(event: PointerEvent<HTMLDivElement>) {
    const active = drawRef.current; if (!active || active.pointerId !== event.pointerId) return;
    const point = toCanvas(event.clientX, event.clientY);
    const points = active.tool === "pen" ? [...active.points, point] : active.points;
    drawRef.current = { ...active, current: point, points };
    const kind = active.tool === "pen" ? "freehand" : active.tool;
    setDrawPreview({ kind: kind as ShapeKind, start: active.start, current: point, points, stroke: strokeColor, strokeWidth });
  }
  function endDraw(event: PointerEvent<HTMLDivElement>) {
    const active = drawRef.current; if (!active || active.pointerId !== event.pointerId) return;
    drawRef.current = null; setDrawPreview(null);
    void finalizeDraw(active);
  }

  function bboxOf(points: Point[]) {
    const xs = points.map((p) => p.x); const ys = points.map((p) => p.y);
    return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  }

  async function finalizeDraw(active: DrawState) {
    if (!canvas) return;
    const start = active.start; const current = active.current;
    const left = Math.min(start.x, current.x); const top = Math.min(start.y, current.y);
    const width = Math.abs(current.x - start.x); const height = Math.abs(current.y - start.y);
    let points: Point[] | undefined;
    let frameId: string | null = null;
    if (active.tool === "pen") {
      const box = bboxOf(active.points);
      points = active.points.map((p) => ({ x: p.x - box.left, y: p.y - box.top }));
      const penW = Math.max(0.1, box.right - box.left); const penH = Math.max(0.1, box.bottom - box.top);
      const payload: ShapePayload = { kind: "freehand", stroke: strokeColor, strokeWidth, points };
      frameId = itemFrameId({ x: box.left, y: box.top, width: penW, height: penH, type: "shape", payload });
      addAnnotatedItem({ id: newSyncId(), canvasId: canvas.id, assetId: null, type: "shape", parentFrameId: frameId, x: box.left, y: box.top, width: penW, height: penH, zIndex: items.length + 1, rotation: 0, name: null, thumbnailUrl: null, payload, lastRev: 0 });
      return;
    }
    if (active.tool === "arrow" || active.tool === "line") {
      points = [{ x: start.x - left, y: start.y - top }, { x: current.x - left, y: current.y - top }];
    }
    const payload: ShapePayload = { kind: active.tool as ShapeKind, stroke: strokeColor, strokeWidth, points };
    frameId = itemFrameId({ x: left, y: top, width: Math.max(0.1, width), height: Math.max(0.1, height), type: "shape", payload });
    addAnnotatedItem({ id: newSyncId(), canvasId: canvas.id, assetId: null, type: "shape", parentFrameId: frameId, x: left, y: top, width: Math.max(0.1, width), height: Math.max(0.1, height), zIndex: items.length + 1, rotation: 0, name: null, thumbnailUrl: null, payload, lastRev: 0 });
  }

  /** 新建标记元素：本地立即出现并选中，再进队列补传（离线也能画）。 */
  function addAnnotatedItem(item: CanvasItem) {
    setItems((current) => [...current, item]);
    clearFrameSelection();
    selectItems([item.id], item.id);
    sync.markItem(item as SyncItem, true);
  }

  async function createTextItem(point: Point) {
    if (!canvas) return;
    const width = 180; const height = 40;
    const defaults: TextPayload = { text: "", color: strokeColor, fontSize, textAlign: "left", verticalAlign: "top", autoWidth: true, autoHeight: true };
    const frameId = itemFrameId({ x: point.x, y: point.y, width, height, type: "text", payload: defaults });
    const created: CanvasItem = {
      id: newSyncId(), canvasId: canvas.id, assetId: null, type: "text", parentFrameId: frameId,
      x: point.x, y: point.y, width, height, zIndex: items.length + 1, rotation: 0,
      name: null, thumbnailUrl: null, payload: defaults, lastRev: 0,
    };
    setItems((current) => [...current, created]);
    setEditingTextId(created.id);
    clearFrameSelection();
    selectItems([created.id], created.id);
    sync.markItem(created as SyncItem, true);
  }

  function commitText(item: CanvasItem, raw: string) {
    setEditingTextId(null);
    setTool("pointer"); // 编辑完成后回到指针工具：再点空白处只会取消选择，不会新建文本框
    const text = (raw ?? "").trim();
    if (!text) { void deleteCanvasItems([item.id]); return; }
    const previous = item.payload && "text" in item.payload ? item.payload as TextPayload : null;
    const payload: TextPayload = {
      text,
      color: previous?.color || strokeColor,
      fontSize: previous?.fontSize || 18,
      ...(previous ? { bold: previous.bold, italic: previous.italic, underline: previous.underline, strikeThrough: previous.strikeThrough, textAlign: previous.textAlign, verticalAlign: previous.verticalAlign, autoWidth: previous.autoWidth, autoHeight: previous.autoHeight } : {}),
    };
    void updateItemById(item.id, { payload });
  }

  /** 读取可编辑文本的纯文本：innerText 会把 <br> 与块级元素转成换行，textContent 会丢掉 <br> 的换行。 */
  function editableText(el: HTMLElement | null): string {
    if (!el) return "";
    return typeof el.innerText === "string" && el.innerText.trim() !== "" ? el.innerText : (el.textContent ?? "");
  }

  // ---- 标记元素移动 / 缩放 ----
  function startAnnotationInteraction(event: PointerEvent<HTMLElement>, item: CanvasItem, mode: "move" | "resize", direction: ResizeDirection = "se") {
    if (readOnly) return;
    if (isPanGesture(event)) return;
    event.stopPropagation();
    if (event.button !== 0) return;
    if (editingTextId === item.id) return;
    let movingIds: string[];
    if (mode === "resize") {
      movingIds = [item.id]; selectItems(movingIds, item.id); clearFrameSelection();
    } else if (event.shiftKey) {
      if (selectedItemIds.includes(item.id)) { selectItems(selectedItemIds.filter((id) => id !== item.id)); return; }
      movingIds = [...selectedItemIds, item.id]; selectItems(movingIds, item.id); // 保留 Frame 选择，可构成混合多选
    } else if (selectedItemIds.includes(item.id) && selectedFrameIds.length) {
      // 标记元素与 Frame 混合选中：拖动任一成员整组移动
      event.currentTarget.setPointerCapture(event.pointerId);
      startMixedDrag(event);
      return;
    } else if (selectedItemIds.includes(item.id)) movingIds = selectedItemIds;
    else { movingIds = [item.id]; selectItems(movingIds, item.id); clearFrameSelection(); }
    // 自动宽/高的文本：被拖动的轴从当前内容尺寸开始缩放，而不是旧的存储尺寸
    let baseWidth = item.width; let baseHeight = item.height;
    const textPayload = item.payload && "text" in item.payload ? item.payload as TextPayload : null;
    if (mode === "resize" && textPayload && (textPayload.autoWidth || textPayload.autoHeight)) {
      const el = viewportRef.current?.querySelector<HTMLElement>(`[data-item-id="${item.id}"] .annotation-text, [data-item-id="${item.id}"] .annotation-text-editor`);
      if (el) {
        const rect = el.getBoundingClientRect();
        if (textPayload.autoWidth) baseWidth = Math.max(20, Math.round(rect.width / view.zoom));
        if (textPayload.autoHeight) baseHeight = Math.max(16, Math.round(rect.height / view.zoom));
      }
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    const itemSnapshots = Object.fromEntries(items.filter((entry) => movingIds.includes(entry.id)).map((entry) => [entry.id, { ...entry }]));
    interaction.current = { itemId: item.id, pointerId: event.pointerId, mode, direction, startX: event.clientX, startY: event.clientY, x: item.x, y: item.y, width: baseWidth, height: baseHeight, itemStarts: Object.fromEntries(items.filter((entry) => movingIds.includes(entry.id)).map((entry) => [entry.id, { x: entry.x, y: entry.y }])), itemSnapshots };
  }
  function moveAnnotation(event: PointerEvent<HTMLElement>) {
    if (frameMoveRef.current?.pointerId === event.pointerId) { moveFrame(event); return; } // 混合整体拖动
    const active = interaction.current; if (!active || active.pointerId !== event.pointerId) return;
    const dx = (event.clientX - active.startX) / view.zoom; const dy = (event.clientY - active.startY) / view.zoom;
    setItems((current) => current.map((item) => {
      if (active.mode === "move") {
        const start = active.itemStarts[item.id]; if (!start) return item;
        return { ...item, x: start.x + dx, y: start.y + dy };
      }
      if (item.id !== active.itemId) return item;
      const payload = item.payload;
      const isText = payload && "text" in payload;
      const minW = isText ? 20 : 2;
      const minH = isText ? 16 : 2;
      // 方向感知缩放：四角自由缩放，四边只缩放单轴，锚定对侧
      const dir = active.direction ?? "se";
      let left = active.x; let top = active.y;
      let w = active.width; let h = active.height;
      if (dir.includes("e")) w = active.width + dx;
      if (dir.includes("w")) { w = active.width - dx; left = active.x + dx; }
      if (dir.includes("s")) h = active.height + dy;
      if (dir.includes("n")) { h = active.height - dy; top = active.y + dy; }
      if (w < minW) { w = minW; if (dir.includes("w")) left = active.x + active.width - minW; }
      if (h < minH) { h = minH; if (dir.includes("n")) top = active.y + active.height - minH; }
      const width = Math.round(w); const height = Math.round(h);
      if (payload && "kind" in payload && payload.kind === "freehand" && payload.points) {
        const scaleX = width / Math.max(1, active.width); const scaleY = height / Math.max(1, active.height);
        return { ...item, x: left, y: top, width, height, payload: { ...payload, points: payload.points.map((p) => ({ x: p.x * scaleX, y: p.y * scaleY })) } };
      }
      if (payload && "text" in payload) {
        // 文本：缩放只改变文本框的展示范围（宽高），字号保持不变；拖哪条轴就只退出对应的自动尺寸——
        // 只拖宽度边（e/w）保持自动高度，只拖高度边（n/s）保持自动宽度，拖角（宽高同时）才两个都退出。
        const textPayload = payload as TextPayload;
        const changesWidth = dir.includes("e") || dir.includes("w");
        const changesHeight = dir.includes("n") || dir.includes("s");
        const nextPayload = { ...textPayload };
        if (changesWidth && textPayload.autoWidth) nextPayload.autoWidth = false;
        if (changesHeight && textPayload.autoHeight) nextPayload.autoHeight = false;
        return { ...item, x: left, y: top, width, height, payload: nextPayload };
      }
      return { ...item, x: left, y: top, width, height };
    }));
  }
  async function endAnnotation(event: PointerEvent<HTMLElement>) {
    if (frameMoveRef.current?.pointerId === event.pointerId) { endFrameMove(event); return; } // 混合整体拖动落点
    const active = interaction.current; if (!active || active.pointerId !== event.pointerId) return;
    interaction.current = null;
    if (!canvas) return;
    const changedItems = items.filter((entry) => active.mode === "move" ? Boolean(active.itemStarts[entry.id]) : entry.id === active.itemId);
    if (!changedItems.length) return;
    // 移动结束后按“与 Frame 是否有交集”重新归属
    const updatedItems = changedItems.map((item) => {
      const frameId = itemFrameId(item);
      return item.parentFrameId === frameId ? item : { ...item, parentFrameId: frameId };
    });
    if (updatedItems.some((item, index) => item.parentFrameId !== changedItems[index].parentFrameId)) {
      setItems((current) => current.map((entry) => updatedItems.find((u) => u.id === entry.id) ?? entry));
    }
    // 落点立即入栈；保存失败时保留本地值，由同步状态提示
    const undoSnapshots = active.mode === "move" ? collectItemUndoSnapshots(active.itemSnapshots) : [];
    const undoEntry: BoardUndoEntry | null = undoSnapshots.length ? { kind: "move", canvasId, frameSnapshots: [], itemSnapshots: undoSnapshots } : null;
    if (undoEntry) pushUndo(undoEntry);
    savingRef.current += 1;
    try {
      await submitCanvasOps(updatedItems.map((item) => ({ op: "update" as const, item })));
    } catch (error) {
      onMessage(error instanceof Error ? error.message : "布局保存失败");
    } finally { savingRef.current -= 1; }
  }

  // ---- 托盘：拖拽插入 / 搜索 / 标签批量 ----
  type FrameRect = { left: number; top: number; right: number; bottom: number };
  function rectsOverlap(ax1: number, ay1: number, ax2: number, ay2: number, r: FrameRect) {
    return ax1 <= r.right && ax2 >= r.left && ay1 <= r.bottom && ay2 >= r.top;
  }
  function pointInRect(px: number, py: number, r: FrameRect) {
    return px >= r.left && px <= r.right && py >= r.top && py <= r.bottom;
  }
  function segmentIntersectsRect(ax: number, ay: number, bx: number, by: number, r: FrameRect) {
    if (Math.max(ax, bx) < r.left || Math.min(ax, bx) > r.right) return false;
    if (Math.max(ay, by) < r.top || Math.min(ay, by) > r.bottom) return false;
    if (pointInRect(ax, ay, r) || pointInRect(bx, by, r)) return true;
    const dx = bx - ax; const dy = by - ay;
    let t0 = 0; let t1 = 1;
    const p = [-dx, dx, -dy, dy];
    const q = [ax - r.left, r.right - ax, ay - r.top, r.bottom - ay];
    for (let i = 0; i < 4; i++) {
      if (p[i] === 0) { if (q[i] < 0) return false; }
      else {
        const t = q[i] / p[i];
        if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
        else { if (t < t0) return false; if (t < t1) t1 = t; }
      }
    }
    return true;
  }
  function clampToRange(v: number, lo: number, hi: number) { return Math.max(lo, Math.min(hi, v)); }
  /** 椭圆（绝对坐标）与矩形的相交判定：把矩形仿射变换到单位圆空间，用“圆 vs 矩形”最近点法，精确且覆盖所有相交形态。 */
  function ellipseIntersectsRect(cx: number, cy: number, rx: number, ry: number, r: FrameRect) {
    if (rx <= 0 || ry <= 0) return false;
    const minUx = Math.min((r.left - cx) / rx, (r.right - cx) / rx);
    const maxUx = Math.max((r.left - cx) / rx, (r.right - cx) / rx);
    const minUy = Math.min((r.top - cy) / ry, (r.bottom - cy) / ry);
    const maxUy = Math.max((r.top - cy) / ry, (r.bottom - cy) / ry);
    const px = clampToRange(0, minUx, maxUx);
    const py = clampToRange(0, minUy, maxUy);
    return px * px + py * py <= 1;
  }
  /** 元素与 Frame 是否真实相交：图片/矩形/文本按包围盒；椭圆/直线/箭头/手绘按真实几何。 */
  function shapeIntersectsFrame(item: Pick<CanvasItem, "x" | "y" | "width" | "height" | "type" | "payload">, frame: PageFrame) {
    const r: FrameRect = { left: frame.x, top: frame.y, right: frame.x + frame.width, bottom: frame.y + frame.height };
    if (item.type !== "shape") return rectsOverlap(item.x, item.y, item.x + item.width, item.y + item.height, r);
    const payload = item.payload;
    if (!payload || !("kind" in payload)) return false;
    const kind = payload.kind;
    if (kind === "rect") return rectsOverlap(item.x, item.y, item.x + item.width, item.y + item.height, r);
    if (kind === "ellipse") return ellipseIntersectsRect(item.x + item.width / 2, item.y + item.height / 2, item.width / 2, item.height / 2, r);
    if (kind === "line" || kind === "arrow") {
      const a = payload.points?.[0] ?? { x: 0, y: 0 };
      const b = payload.points?.[1] ?? { x: item.width, y: item.height };
      return segmentIntersectsRect(item.x + a.x, item.y + a.y, item.x + b.x, item.y + b.y, r);
    }
    if (kind === "freehand" && payload.points?.length) {
      for (let i = 1; i < payload.points.length; i++) {
        const prev = payload.points[i - 1]; const cur = payload.points[i];
        if (segmentIntersectsRect(item.x + prev.x, item.y + prev.y, item.x + cur.x, item.y + cur.y, r)) return true;
      }
    }
    return false;
  }
  /** 元素与 Frame 有交集（按真实几何判定）即归属该 Frame，按 bbox 重叠面积取最大者，无交集返回 null。 */
  function itemFrameId(item: Pick<CanvasItem, "x" | "y" | "width" | "height" | "type" | "payload">): string | null {
    let best: { id: string; area: number } | null = null;
    for (const frame of frames) {
      if (!shapeIntersectsFrame(item, frame)) continue;
      const ix = Math.min(item.x + item.width, frame.x + frame.width) - Math.max(item.x, frame.x);
      const iy = Math.min(item.y + item.height, frame.y + frame.height) - Math.max(item.y, frame.y);
      const area = Math.max(0, ix) * Math.max(0, iy);
      if (!best || area > best.area) best = { id: frame.id, area };
    }
    return best?.id ?? null;
  }

  /** 记录一次可撤销的移动/删除；栈上限 50，超出丢弃最早的记录。 */
  function pushUndo(entry: BoardUndoEntry) {
    undoStack.current.push(entry);
    if (undoStack.current.length > 50) undoStack.current.shift();
  }

  /** 把拖动开始时的元素快照换算为“移动前”的撤销快照：只回退坐标与 Frame 归属，保留层级等最终字段。 */
  function collectItemUndoSnapshots(snapshots: Record<string, CanvasItem>): CanvasItem[] {
    const result: CanvasItem[] = [];
    for (const start of Object.values(snapshots)) {
      const current = items.find((entry) => entry.id === start.id);
      if (!current) continue;
      if (current.x === start.x && current.y === start.y && current.parentFrameId === start.parentFrameId) continue;
      result.push({ ...current, x: start.x, y: start.y, parentFrameId: start.parentFrameId });
    }
    return result;
  }

  async function undoLastBoardMove() {
    // 先等待进行中的移动保存完成，避免撤销 PATCH 与保存 PATCH 乱序
    if (savingRef.current > 0) await waitForPendingSaves();
    const entry = undoStack.current.pop();
    if (!entry || entry.canvasId !== canvasIdRef.current) return;

    if (entry.kind === "delete") {
      // 删除撤销：把服务端已删掉的元素重新插回，并恢复 Frame 快照
      await waitForPendingSaves();
      const existingItemIds = new Set(itemsRef.current.map((item) => item.id));
      const existingFrameIds = new Set(framesByCanvasRef.current[entry.canvasId]?.map((frame) => frame.id) ?? []);
      const framesToRestore = entry.frameSnapshots.filter((frame) => !existingFrameIds.has(frame.id));
      const itemsToRestore = entry.itemSnapshots.filter((item) => !existingItemIds.has(item.id));
      if (!framesToRestore.length && !itemsToRestore.length) return;
      try {
        savingRef.current += 1;
        if (framesToRestore.length) {
          const currentFrames = framesByCanvasRef.current[entry.canvasId] ?? [];
          const next = { ...framesByCanvasRef.current, [entry.canvasId]: [...currentFrames, ...framesToRestore] };
          framesByCanvasRef.current = next;
          persistFrames(next);
        }
        if (itemsToRestore.length) {
          itemsRef.current = [...itemsRef.current, ...itemsToRestore];
          setItems((current) => [...current, ...itemsToRestore]);
          await submitCanvasOps(itemsToRestore.map((item) => ({ op: "insert" as const, item })));
        }
        onMessage("已撤销删除");
      } catch (error) {
        onMessage(error instanceof Error ? error.message : "撤销删除失败");
      } finally {
        savingRef.current -= 1;
      }
      return;
    }

    // 只撤销仍然存在的对象：期间被删除的元素/Frame 直接跳过
    const existingItemIds = new Set(itemsRef.current.map((item) => item.id));
    const existingFrameIds = new Set(framesByCanvasRef.current[entry.canvasId]?.map((frame) => frame.id) ?? []);
    const frameSnapshots = entry.frameSnapshots.filter((frame) => existingFrameIds.has(frame.id));
    const itemSnapshots = entry.itemSnapshots.filter((snapshot) => existingItemIds.has(snapshot.id));
    if (!frameSnapshots.length && !itemSnapshots.length) return;
    try {
      if (frameSnapshots.length) {
        // 只回退位置：保留 Frame 后续的缩放/重命名等不在撤销栈内的修改
        const before = new Map(frameSnapshots.map((frame) => [frame.id, frame]));
        const currentByCanvas = framesByCanvasRef.current;
        const next = {
          ...currentByCanvas,
          [entry.canvasId]: (currentByCanvas[entry.canvasId] ?? []).map((frame) => {
            const start = before.get(frame.id);
            return start ? { ...frame, x: start.x, y: start.y } : frame;
          }),
        };
        framesByCanvasRef.current = next;
        persistFrames(next);
      }
      if (itemSnapshots.length) {
        const before = new Map(itemSnapshots.map((item) => [item.id, item]));
        setItems((current) => current.map((item) => before.get(item.id) ?? item));
        const activeCanvas = canvasRef.current;
        if (!activeCanvas) return;
        savingRef.current += 1;
        try {
          await submitCanvasOps(itemSnapshots.map((item) => ({ op: "update" as const, item })));
        } finally { savingRef.current -= 1; }
      }
      onMessage("已撤销移动");
    } catch (error) {
      onMessage(error instanceof Error ? error.message : "撤销失败");
    }
  }
  undoRef.current = () => { void undoLastBoardMove(); };

  async function insertImage(asset: Asset, point: Point) {
    if (!canvas) { onMessage("请先创建 Page"); return; }
    const size = aspectSize(asset, 220);
    const x = point.x - size.width / 2; const y = point.y - size.height / 2;
    const frameId = itemFrameId({ x, y, width: size.width, height: size.height, type: "image", payload: null });
    // 客户端生成 id：先出现在画板上，再进队列补传（断网也能拖进来）。
    const created: CanvasItem = {
      id: newSyncId(), canvasId: canvas.id, assetId: asset.id, type: "image", parentFrameId: frameId,
      x, y, width: size.width, height: size.height, zIndex: items.length + 1, rotation: 0,
      name: asset.name, thumbnailUrl: asset.thumbnailUrl, payload: null, lastRev: 0,
    };
    setItems((current) => [...current, created]);
    selectItems([created.id], created.id);
    sync.markItem(created as SyncItem, true);
    onMessage(frameId ? `素材已放入 ${frames.find((f) => f.id === frameId)?.name ?? "Frame"}` : "素材已放入画板");
  }

  async function insertTagBatch(tag: string, point: Point) {
    if (!canvas) { onMessage("请先创建 Page"); return; }
    const tagAssets = assets.filter((asset) => asset.tags.includes(tag));
    if (!tagAssets.length) { onMessage(`标签“${tag}”下没有素材`); return; }
    const cols = Math.ceil(Math.sqrt(tagAssets.length));
    const gap = 24; const width = 160;
    const sized = tagAssets.map((asset) => ({ asset, ...aspectSize(asset, width) }));
    const gridRows = Math.ceil(tagAssets.length / cols);
    const rowH = Math.max(...sized.map((entry) => entry.height));
    const colWidth = width + gap;
    const totalW = cols * colWidth - gap;
    const totalH = gridRows * (rowH + gap) - gap;
    const startX = point.x - totalW / 2;
    const startY = point.y - totalH / 2;
    const frameId = itemFrameId({ x: startX, y: startY, width: totalW, height: totalH, type: "image", payload: null });
    const created: CanvasItem[] = sized.map(({ asset, width: w, height: h }, index) => {
      const col = index % cols; const row = Math.floor(index / cols);
      return {
        id: newSyncId(), canvasId: canvas.id, assetId: asset.id, type: "image", parentFrameId: frameId,
        x: startX + col * colWidth, y: startY + row * (rowH + gap), width: w, height: h,
        zIndex: items.length + index + 1, rotation: 0,
        name: asset.name, thumbnailUrl: asset.thumbnailUrl, payload: null, lastRev: 0,
      };
    });
    setItems((current) => [...current, ...created]);
    for (const item of created) sync.markItem(item as SyncItem, true);
    onMessage(`已把标签“${tag}”的 ${tagAssets.length} 个素材批量放入画板`);
  }

  function handleAssetDragStart(event: DragEvent<HTMLButtonElement>, asset: Asset) {
    if (readOnly) return;
    event.dataTransfer.setData("application/x-artdb-asset", asset.id);
    event.dataTransfer.effectAllowed = "copy";
  }
  function handleTagDragStart(event: DragEvent<HTMLButtonElement>, tag: string) {
    event.dataTransfer.setData("application/x-artdb-tag", tag);
    event.dataTransfer.effectAllowed = "copy";
  }
  function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (readOnly) return;
    event.preventDefault();
    const point = toCanvas(event.clientX, event.clientY);
    const assetId = event.dataTransfer.getData("application/x-artdb-asset");
    const tag = event.dataTransfer.getData("application/x-artdb-tag");
    if (assetId) { const asset = assets.find((entry) => entry.id === assetId); if (asset) void insertImage(asset, point); }
    else if (tag) { void insertTagBatch(tag, point); }
  }

  const projectTags = [...new Set(assets.flatMap((asset) => asset.tags))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  const query = searchInput.trim().toLowerCase();
  const filteredAssets = assets.filter((asset) => {
    const matchesTagFilter = !tagFilter || asset.tags.includes(tagFilter);
    const matchesQuery = !query || asset.name.toLowerCase().includes(query) || asset.tags.some((tag) => tag.toLowerCase().includes(query));
    return matchesTagFilter && matchesQuery;
  });

  const topZ = Math.max(0, ...items.map((item) => item.zIndex));
  const bottomZ = Math.min(0, ...items.map((item) => item.zIndex));
  const controlSize = Math.max(9, 10 / view.zoom);
  const titleScale = Math.max(1, 1 / view.zoom);

  // 单个文本元素（正在编辑或选中）时显示悬浮格式面板
  const selectedTextItem = editingTextId
    ? items.find((entry) => entry.id === editingTextId && entry.type === "text") ?? null
    : selectedItemIds.length === 1
      ? items.find((entry) => entry.id === selectedItemIds[0] && entry.type === "text") ?? null
      : null;

  /** 若正在编辑该文本，先把编辑器内容并入 payload（空内容则删除元素并返回 null），避免格式操作覆盖未保存的文字。 */
  function textPayloadForFormatChange(item: CanvasItem): TextPayload | null {
    const base = item.payload && "text" in item.payload ? item.payload as TextPayload : null;
    if (!base) return null;
    if (editingTextId !== item.id) return base;
    const editor = viewportRef.current?.querySelector<HTMLElement>(`[data-item-id="${item.id}"] .annotation-text-editor`) ?? null;
    const raw = editableText(editor).trim();
    if (!raw) { void deleteCanvasItems([item.id]); return null; }
    setEditingTextId(null);
    return { ...base, text: raw };
  }

  function applyTextFormat(patch: Partial<TextPayload>) {
    if (!selectedTextItem) return;
    const next = textPayloadForFormatChange(selectedTextItem);
    if (!next) return;
    void updateItemById(selectedTextItem.id, { payload: { ...next, ...patch } });
  }

  function toggleTextAutoWidth() {
    if (!selectedTextItem) return;
    const next = textPayloadForFormatChange(selectedTextItem);
    if (!next) return;
    if (next.autoWidth) {
      // 关闭自动宽度：把框宽写为当前内容宽度，避免跳回旧的存储宽度
      let width = selectedTextItem.width;
      const el = viewportRef.current?.querySelector<HTMLElement>(`[data-item-id="${selectedTextItem.id}"] .annotation-text, [data-item-id="${selectedTextItem.id}"] .annotation-text-editor`);
      if (el) width = Math.max(20, Math.round(el.getBoundingClientRect().width / view.zoom));
      void updateItemById(selectedTextItem.id, { width, payload: { ...next, autoWidth: false } });
    } else {
      void updateItemById(selectedTextItem.id, { payload: { ...next, autoWidth: true } });
    }
  }

  function toggleTextAutoHeight() {
    if (!selectedTextItem) return;
    const next = textPayloadForFormatChange(selectedTextItem);
    if (!next) return;
    if (next.autoHeight) {
      // 关闭自动高度：把框高写为当前内容高度
      let height = selectedTextItem.height;
      const el = viewportRef.current?.querySelector<HTMLElement>(`[data-item-id="${selectedTextItem.id}"] .annotation-text, [data-item-id="${selectedTextItem.id}"] .annotation-text-editor`);
      if (el) height = Math.max(16, Math.round(el.getBoundingClientRect().height / view.zoom));
      void updateItemById(selectedTextItem.id, { height, payload: { ...next, autoHeight: false } });
    } else {
      void updateItemById(selectedTextItem.id, { payload: { ...next, autoHeight: true } });
    }
  }

  const textFormatPanelPos = (() => {
    if (!selectedTextItem) return null;
    const screenX = view.x + selectedTextItem.x * view.zoom;
    const screenY = view.y + selectedTextItem.y * view.zoom;
    const vpWidth = viewportRef.current?.clientWidth ?? 0;
    const PANEL_WIDTH = 650;
    const left = Math.max(8, Math.min(screenX, Math.max(8, vpWidth - PANEL_WIDTH - 8)));
    return { left, top: Math.max(8, screenY - 54) };
  })();

  function renderImageItem(item: CanvasItem) {
    return <article key={item.id} className={`canvas-item ${selectedItemIds.includes(item.id) ? "selected" : ""}`} style={{ left: item.x, top: item.y, width: item.width, height: item.height, zIndex: item.zIndex, transform: `rotate(${item.rotation}deg)` }} onPointerDown={(event) => startInteraction(event, item, "move")} onPointerMove={moveInteraction} onPointerUp={(event) => void endInteraction(event)} onDoubleClick={(event) => { event.stopPropagation(); onSelectAsset(item.assetId!); }} onContextMenu={(event) => openItemMenu(event, item)} title="双击查看素材详情">
      {item.thumbnailUrl ? <img src={item.thumbnailUrl} alt={item.name ?? ""} draggable={false} /> : <div className="canvas-item-empty">{item.name ?? "图片"}</div>}
      {RESIZE_DIRECTIONS.map((dir) => (
        <button key={dir} type="button" className={`resize-handle handle-${dir}`} aria-label={`从 ${dir} 方向调整素材大小`} onPointerDown={(event) => startInteraction(event, item, "resize", dir)} onPointerMove={moveInteraction} onPointerUp={(event) => void endInteraction(event)} />
      ))}
    </article>;
  }

  function renderShape(payload: ShapePayload, boxWidth: number, boxHeight: number) {
    const stroke = payload.stroke || strokeColor;
    const width = payload.strokeWidth || strokeWidth;
    const sx = Math.max(0.25, width / view.zoom);
    if (payload.kind === "freehand" && payload.points?.length) {
      const d = payload.points.map((p, index) => `${index === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
      return <svg className="annotation-shape" viewBox={`0 0 ${Math.max(1, boxWidth)} ${Math.max(1, boxHeight)}`} preserveAspectRatio="none" width="100%" height="100%"><path d={d} fill="none" stroke={stroke} strokeWidth={sx} strokeLinecap="round" strokeLinejoin="round" /></svg>;
    }
    if (payload.kind === "line" || payload.kind === "arrow") {
      const a = payload.points?.[0] ?? { x: 0, y: 0 }; const b = payload.points?.[1] ?? { x: boxWidth, y: boxHeight };
      return <svg className="annotation-shape" viewBox={`0 0 ${Math.max(1, boxWidth)} ${Math.max(1, boxHeight)}`} preserveAspectRatio="none" width="100%" height="100%"><line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={stroke} strokeWidth={sx} strokeLinecap="round" />{payload.kind === "arrow" ? <g transform={`translate(${b.x},${b.y}) rotate(${Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI})`}><path d={`M ${-sx * 2} ${-sx * 1.6} L 0 0 L ${-sx * 2} ${sx * 1.6}`} fill="none" stroke={stroke} strokeWidth={sx} strokeLinejoin="round" /></g> : null}</svg>;
    }
    return <svg className="annotation-shape" viewBox={`0 0 ${Math.max(1, boxWidth)} ${Math.max(1, boxHeight)}`} preserveAspectRatio="none" width="100%" height="100%">{payload.kind === "rect" ? <rect x={sx / 2} y={sx / 2} width={Math.max(1, boxWidth - sx)} height={Math.max(1, boxHeight - sx)} fill="none" stroke={stroke} strokeWidth={sx} /> : <ellipse cx={boxWidth / 2} cy={boxHeight / 2} rx={Math.max(1, (boxWidth - sx) / 2)} ry={Math.max(1, (boxHeight - sx) / 2)} fill="none" stroke={stroke} strokeWidth={sx} />}</svg>;
  }

  function renderAnnotation(item: CanvasItem) {
    const selected = selectedItemIds.includes(item.id);
    const payload = item.payload;
    const isText = item.type === "text";
    const itemWidth = Math.max(1, item.width); const itemHeight = Math.max(1, item.height);
    if (isText) {
      const textPayload = payload && "text" in payload ? payload as TextPayload : null;
      const textStyle = textDisplayStyle(textPayload, strokeColor);
      return <article key={item.id} data-item-id={item.id} className={`canvas-item annotation-item ${textPayload?.autoWidth ? "text-auto-width" : ""} ${textPayload?.autoHeight ? "text-auto-height" : ""} ${selected ? "selected" : ""}`} style={{ left: item.x, top: item.y, ...(textPayload?.autoWidth ? { width: "max-content", maxWidth: AUTO_WIDTH_MAX } : { width: item.width }), ...(textPayload?.autoHeight ? {} : { height: item.height }), zIndex: item.zIndex }} onPointerDown={(event) => startAnnotationInteraction(event, item, "move")} onPointerMove={moveAnnotation} onPointerUp={(event) => void endAnnotation(event)} onContextMenu={(event) => openItemMenu(event, item)} onDoubleClick={(event) => { event.stopPropagation(); setEditingTextId(item.id); }}>
        {editingTextId === item.id
          ? <div key="text-editor" className="annotation-text-editor" contentEditable suppressContentEditableWarning autoFocus style={textStyle} ref={(el) => { if (!el) return; if (el.dataset.initialized === undefined) { el.dataset.initialized = "1"; el.textContent = textPayload?.text ?? ""; el.focus(); const range = document.createRange(); range.selectNodeContents(el); range.collapse(false); const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(range); } }} onBlur={(event) => commitText(item, editableText(event.currentTarget))} onKeyDown={(event) => { if (event.nativeEvent.isComposing) return; if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); (event.currentTarget as HTMLElement).blur(); } if (event.key === "Escape") { setTool("pointer"); (event.currentTarget as HTMLElement).blur(); } }} />
          : <div key="text-display" className="annotation-text" style={textStyle}><span>{textPayload?.text ?? ""}</span></div>}
        {!editingTextId && selected ? RESIZE_DIRECTIONS.map((dir) => (
          <button key={dir} type="button" className={`resize-handle handle-${dir}`} aria-label={`从 ${dir} 方向调整大小`} onPointerDown={(event) => startAnnotationInteraction(event, item, "resize", dir)} onPointerMove={moveAnnotation} onPointerUp={(event) => void endAnnotation(event)} />
        )) : null}
      </article>;
    }
    return <article key={item.id} className={`canvas-item annotation-item ${selected ? "selected" : ""}`} style={{ left: item.x, top: item.y, width: item.width, height: item.height, zIndex: item.zIndex }} onPointerDown={(event) => startAnnotationInteraction(event, item, "move")} onPointerMove={moveAnnotation} onPointerUp={(event) => void endAnnotation(event)} onContextMenu={(event) => openItemMenu(event, item)}>
      {payload && "kind" in payload ? renderShape(payload as ShapePayload, itemWidth, itemHeight) : null}
      {selected ? RESIZE_DIRECTIONS.map((dir) => (
        <button key={dir} type="button" className={`resize-handle handle-${dir}`} aria-label={`从 ${dir} 方向调整大小`} onPointerDown={(event) => startAnnotationInteraction(event, item, "resize", dir)} onPointerMove={moveAnnotation} onPointerUp={(event) => void endAnnotation(event)} />
      )) : null}
    </article>;
  }

  function renderPreviewShape() {
    if (!drawPreview) return null;
    const box = drawPreview.kind === "freehand" ? bboxOf(drawPreview.points.length ? drawPreview.points : [drawPreview.start, drawPreview.current]) : { left: Math.min(drawPreview.start.x, drawPreview.current.x), top: Math.min(drawPreview.start.y, drawPreview.current.y), right: Math.max(drawPreview.start.x, drawPreview.current.x), bottom: Math.max(drawPreview.start.y, drawPreview.current.y) };
    const width = Math.max(1, box.right - box.left); const height = Math.max(1, box.bottom - box.top);
    const payload: ShapePayload = { kind: drawPreview.kind, stroke: drawPreview.stroke, strokeWidth: drawPreview.strokeWidth, points: drawPreview.kind === "freehand" ? drawPreview.points.map((p) => ({ x: p.x - box.left, y: p.y - box.top })) : (drawPreview.kind === "arrow" || drawPreview.kind === "line" ? [{ x: drawPreview.start.x - box.left, y: drawPreview.start.y - box.top }, { x: drawPreview.current.x - box.left, y: drawPreview.current.y - box.top }] : undefined) };
    return <div className="annotation-preview" style={{ left: box.left, top: box.top, width, height, zIndex: 100000 }}>{renderShape(payload, width, height)}</div>;
  }

  return (
    <section className={`board-shell ${focusMode ? "focus-mode" : ""}`}>
      <div className="flex min-h-[52px] flex-wrap items-center justify-between gap-2.5 border-b border-line px-[13px] py-[9px]">
        <div className="flex min-w-0 items-center gap-2.5" aria-label="Pages">
          <span className="text-2xs font-semibold uppercase tracking-[.08em] text-faint">Pages</span>
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
            {canvases.map((entry) => editingPageId === entry.id ? (
              <Input
                key={entry.id}
                size="sm"
                className="h-[30px] w-[120px] border-accent px-2 text-sm"
                value={pageNameDraft}
                maxLength={50}
                autoFocus
                aria-label="修改 Page 名称"
                onChange={(event) => setPageNameDraft(event.target.value)}
                onBlur={() => void renameCanvas(entry.id, entry.name, pageNameDraft)}
                onKeyDown={(event) => handlePageNameKeyDown(event, entry)}
              />
            ) : (
              <button
                type="button"
                className={cn(
                  "flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-sm border px-2.5 text-sm transition-colors",
                  entry.id === canvasId ? "border-line bg-white text-ink" : "border-transparent text-muted hover:text-ink",
                )}
                key={entry.id}
                onClick={() => setCanvasId(entry.id)}
                onDoubleClick={() => startPageRename(entry)}
                title="双击修改 Page 名称"
              >
                {entry.name}
                <span className="text-2xs text-muted">{entry.itemCount}</span>
              </button>
            ))}
            {!readOnly ? (
              <Button variant="ghost" size="xs" className="border border-dashed border-line-strong text-muted" icon={<Plus size={14} aria-hidden />} onClick={() => void createCanvas()}>
                新建 Page
              </Button>
            ) : null}
          </div>
        </div>
        <div className="flex items-center gap-1">
          {canvas && !readOnly ? (
            <>
              <span className="mr-1 flex items-center gap-1 text-2xs text-sage-deep">
                <Check size={13} aria-hidden />
                素材布局已同步
              </span>
              <IconButton size="sm" label="删除 Page" disabled={Boolean(pendingCanvasDeletion)} onClick={() => void deleteCanvas()}>
                <Trash2 size={15} aria-hidden />
              </IconButton>
            </>
          ) : null}
          <IconButton
            size="sm"
            label={focusMode ? "退出专注模式" : "专注显示视图"}
            title={focusMode ? "退出专注模式" : "专注显示视图"}
            onClick={() => setFocusMode((active) => !active)}
          >
            {focusMode ? <Minimize2 size={15} aria-hidden /> : <Maximize2 size={15} aria-hidden />}
          </IconButton>
        </div>
      </div>
      {!readOnly ? (
        <div className="flex min-h-[44px] flex-wrap items-center gap-2.5 border-b border-line px-[13px] py-1.5">
        <div className="flex items-center gap-0.5 rounded-md border border-line bg-surface-muted p-0.5" role="toolbar" aria-label="标记工具">
          {TOOLS.slice(0, 1).map((entry) => {
            const Icon = entry.icon;
            return (
              <IconButton
                key={entry.id}
                size="sm"
                label={entry.label}
                active={tool === entry.id}
                title={entry.shortcut ? `${entry.label}（${entry.shortcut}）` : entry.label}
                onClick={() => {
                  setTool(entry.id);
                  setFrameMode(false);
                  setFrameDraft(null);
                  if (entry.id !== "pointer") setMarkupHidden(false);
                }}
              >
                <Icon size={15} aria-hidden />
              </IconButton>
            );
          })}
          {canvas ? (
            <IconButton
              size="sm"
              label="新建 Frame（按住拖动自定义大小）"
              active={frameMode}
              title={frameMode ? "取消创建 Frame" : "新建 Frame：点击后按住左键拖动自定义大小"}
              onClick={startFrameCreateMode}
            >
              <Frame size={15} aria-hidden />
            </IconButton>
          ) : null}
          {TOOLS.slice(1).map((entry) => {
            const Icon = entry.icon;
            return (
              <IconButton
                key={entry.id}
                size="sm"
                label={entry.label}
                active={tool === entry.id}
                title={entry.shortcut ? `${entry.label}（${entry.shortcut}）` : entry.label}
                onClick={() => {
                  setTool(entry.id);
                  setFrameMode(false);
                  setFrameDraft(null);
                  if (entry.id !== "pointer") setMarkupHidden(false);
                }}
              >
                <Icon size={15} aria-hidden />
              </IconButton>
            );
          })}
        </div>
        <label className="flex items-center gap-1 rounded-md border border-line bg-white p-1" title="描边颜色">
          <input type="color" className="size-6 cursor-pointer border-0 bg-transparent p-0" value={strokeColor} onChange={(event) => setStrokeColor(event.target.value)} />
        </label>
        <label className="flex items-center gap-1 rounded-md border border-line bg-white px-1.5 py-1" title="描边粗细">
          <input type="range" className="w-20 accent-sage" min={1} max={12} value={strokeWidth} onChange={(event) => setStrokeWidth(Number(event.target.value))} />
        </label>
        <label className="flex min-h-[30px] items-center gap-1.5 rounded-md border border-line bg-white px-2 text-muted" title="字号（选中文本时调整当前文本，否则作为新建文本默认字号）">
          <Type size={13} aria-hidden />
          <Input
            size="sm"
            type="number"
            className="h-6 w-12 border-0 bg-transparent px-0 text-sm text-ink"
            min={8}
            max={120}
            value={fontSize}
            onChange={(event) => handleFontSizeChange(Number(event.target.value))}
            aria-label="字号"
          />
        </label>
        <Button
          size="sm"
          variant={markupHidden ? "primary" : "secondary"}
          className="ml-auto"
          icon={markupHidden ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
          onClick={() => setMarkupHidden((hidden) => !hidden)}
          title={markupHidden ? "显示标记" : "隐藏全部标记"}
        >
          {markupHidden ? "标记已隐藏" : "隐藏标记"}
        </Button>
      </div>
      ) : null}
      {loading ? (
        <div className="flex min-h-[570px] items-center justify-center gap-2 text-md text-muted">
          <Spinner size={20} />
          载入 Page…
        </div>
      ) : canvas ? (
        <div className={cn("board-body", readOnly && "read-only")}>
          {!readOnly ? (
          <aside className="overflow-y-auto border-r border-line bg-surface-muted">
            <Button
              variant="ghost"
              size="sm"
              className="h-[42px] w-full justify-start rounded-none border-x-0 border-t-0 border-b border-line px-2.5 text-ink"
              icon={<ImagePlus size={15} aria-hidden />}
              onClick={() => setAssetTrayOpen((open) => !open)}
            >
              项目素材
              <Badge tone="neutral">{assets.length}</Badge>
            </Button>
            {assetTrayOpen ? (
              <div className="flex flex-col gap-[7px] p-[7px]">
                <SearchInput
                  size="sm"
                  value={searchInput}
                  onValueChange={setSearchInput}
                  placeholder="搜索名称或标签"
                  aria-label="搜索项目素材"
                />
                {projectTags.length ? (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="w-full justify-between"
                      icon={<TagIcon size={13} aria-hidden />}
                      onClick={() => setTagsExpanded((open) => !open)}
                    >
                      标签
                      <span className="ml-auto flex items-center gap-1">
                        <Badge tone="neutral">{projectTags.length}</Badge>
                        <ChevronDown size={13} aria-hidden />
                      </span>
                    </Button>
                    {tagsExpanded || searchInput.trim() !== "" ? (
                      <div className="flex flex-wrap gap-1">
                        {projectTags.filter((tag) => !query || tag.toLowerCase().includes(query)).map((tag) => (
                          <TagChip
                            key={tag}
                            active={tagFilter === tag}
                            draggable
                            title={`点击筛选 · 拖到画板批量插入该标签全部素材`}
                            onClick={() => setTagFilter((current) => current === tag ? "" : tag)}
                            onDragStart={(event) => handleTagDragStart(event, tag)}
                          >
                            #{tag}
                          </TagChip>
                        ))}
                      </div>
                    ) : null}
                  </>
                ) : null}
                <div className="grid grid-cols-2 gap-1.5">
                  {filteredAssets.map((asset) => (
                    <button
                      key={asset.id}
                      type="button"
                      draggable
                      title={asset.name}
                      onDragStart={(event) => handleAssetDragStart(event, asset)}
                      className="aspect-square cursor-grab overflow-hidden rounded-sm border border-line-soft bg-white"
                    >
                      {asset.thumbnailUrl ? (
                        <img src={asset.thumbnailUrl} alt="" draggable={false} className="size-full object-cover" />
                      ) : (
                        <span className="block size-full bg-surface-sunken" />
                      )}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </aside>
          ) : null}
          <div ref={viewportRef} className={`board-viewport ${panning ? "panning" : ""} ${spaceHeld ? "space-held" : ""} ${frameMode ? "frame-mode" : ""} ${tool !== "pointer" || frameMode ? "tool-active" : ""}`} onPointerDown={(event) => { if (readOnly) { startPan(event); return; } if (frameMode) { if (isPanGesture(event)) startPan(event); else beginFrameDraw(event); } else if (isPanGesture(event)) startPan(event); else if (tool !== "pointer") beginDraw(event); else startPan(event); }} onPointerMove={(event) => { movePan(event); moveDraw(event); moveFrameDraw(event); }} onPointerUp={(event) => { endPan(event); endDraw(event); endFrameDraw(event); }} onPointerCancel={(event) => { endPan(event); endDraw(event); endFrameDraw(event); }} onAuxClick={(event) => event.preventDefault()} onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }} onDragOver={(event) => { if (readOnly) return; const types = Array.from(event.dataTransfer.types); if (types.includes("application/x-artdb-asset") || types.includes("application/x-artdb-tag")) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDragHint({ x: event.clientX, y: event.clientY, text: types.includes("application/x-artdb-tag") ? "松开批量插入同标签素材" : "松开放入画板" }); } }} onDragLeave={() => setDragHint(null)} onDrop={(event) => { setDragHint(null); if (!readOnly) handleDrop(event); }}>
            <div className="board-page" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
              {frames.map((frame) => {
                const frameSelected = selectedFrameIds.includes(frame.id);
                return <div className={`board-frame ${frameSelected ? "selected" : ""}`} key={frame.id} style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }} onPointerDown={(event) => startFrameMove(event, frame)} onPointerMove={moveFrame} onPointerUp={endFrameMove} onPointerCancel={endFrameMove} onContextMenu={(event) => openFrameMenu(event, frame)}>
                  <div className="board-frame-title" style={{ transform: `scale(${titleScale})` }} onPointerDown={(event) => startFrameMove(event, frame)} onPointerMove={moveFrame} onPointerUp={endFrameMove}>
                    {editingFrameId === frame.id ? <input value={frameNameDraft} maxLength={50} autoFocus aria-label="修改 Frame 名称" onPointerDown={(event) => { if (!isPanGesture(event)) event.stopPropagation(); }} onChange={(event) => setFrameNameDraft(event.target.value)} onBlur={() => finishFrameNameEdit(frame)} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") { setFrameNameDraft(frame.name); setEditingFrameId(null); } }} /> : <button type="button" onPointerDown={(event) => { if (!isPanGesture(event)) event.stopPropagation(); }} onClick={(event) => { if (panning || spaceHeld) return; if (event.shiftKey) { const current = selectedFrameIds; if (current.includes(frame.id)) { const ids = current.filter((id) => id !== frame.id); setSelectedFrameIds(ids); setSelectedFrameId(ids.at(-1) ?? null); } else { setSelectedFrameIds([...current, frame.id]); setSelectedFrameId(frame.id); } } else { selectFrames([frame.id], frame.id); } }} onDoubleClick={(event) => { event.stopPropagation(); startFrameNameEdit(frame); }} title={frame.name}>{frame.name}</button>}
                    {frameDragId === frame.id ? <span>{Math.round(frame.width)} × {Math.round(frame.height)}</span> : null}
                  </div>
                  <div className="board-grid" />
                  {frameSelected && !readOnly && !selectedItemIds.length && selectedFrameId === frame.id && selectedFrameIds.length === 1 ? RESIZE_DIRECTIONS.map((direction) => <button key={direction} className={`frame-selection-handle frame-handle-${direction}`} style={{ width: controlSize, height: controlSize }} type="button" aria-label={`从 ${direction} 方向调整 Frame 大小`} onPointerDown={(event) => startFrameResize(event, frame, direction)} onPointerMove={moveFrameResize} onPointerUp={endFrameResize} onPointerCancel={endFrameResize} />) : null}
                </div>;
              })}
              {[...items].sort((a, b) => a.zIndex - b.zIndex).map((item) => {
                if (markupHidden && item.type !== "image") return null;
                return item.type === "image" ? renderImageItem(item) : renderAnnotation(item);
              })}
              {!markupHidden && drawPreview ? renderPreviewShape() : null}
              {frameDraft ? <div className="board-frame-draft" style={{ left: Math.min(frameDraft.start.x, frameDraft.current.x), top: Math.min(frameDraft.start.y, frameDraft.current.y), width: Math.abs(frameDraft.current.x - frameDraft.start.x), height: Math.abs(frameDraft.current.y - frameDraft.start.y) }} /> : null}
            </div>
            {marquee ? <div className="board-selection-marquee" style={{ left: Math.min(marquee.startX, marquee.currentX), top: Math.min(marquee.startY, marquee.currentY), width: Math.abs(marquee.currentX - marquee.startX), height: Math.abs(marquee.currentY - marquee.startY) }} /> : null}
            {dragHint ? <div className="pointer-events-none fixed z-[30000] rounded-sm bg-ink-popover px-2.5 py-1.5 text-sm text-white shadow-md" style={{ left: dragHint.x + 12, top: dragHint.y + 14 }}>{dragHint.text}</div> : null}
            {!readOnly && textFormatPanelPos && selectedTextItem ? (() => {
              const p = selectedTextItem.payload as TextPayload;
              const align = p.textAlign ?? "left";
              const valign = p.verticalAlign ?? "top";
              const darkButton = "text-white/75 hover:bg-white/10 hover:text-white";
              const darkActive = "bg-white/15 text-white";
              return (
                <div className="absolute z-[9000] flex items-center gap-0.5 rounded-lg border border-ink-soft bg-ink-panel p-1.5 shadow-lg" style={{ left: textFormatPanelPos.left, top: textFormatPanelPos.top }} onPointerDown={(event) => event.stopPropagation()} onPointerMove={(event) => event.stopPropagation()} onPointerUp={(event) => event.stopPropagation()} role="toolbar" aria-label="文本格式">
                  <div className="flex items-center gap-0.5 border-r border-ink-soft pr-1.5" aria-label="水平对齐">
                    <IconButton size="sm" label="左对齐" title="左对齐" className={cn(darkButton, align === "left" && darkActive)} onClick={() => applyTextFormat({ textAlign: "left" })}><AlignLeft size={14} aria-hidden /></IconButton>
                    <IconButton size="sm" label="居中" title="居中" className={cn(darkButton, align === "center" && darkActive)} onClick={() => applyTextFormat({ textAlign: "center" })}><AlignCenter size={14} aria-hidden /></IconButton>
                    <IconButton size="sm" label="右对齐" title="右对齐" className={cn(darkButton, align === "right" && darkActive)} onClick={() => applyTextFormat({ textAlign: "right" })}><AlignRight size={14} aria-hidden /></IconButton>
                  </div>
                  <div className="flex items-center gap-0.5 border-r border-ink-soft pr-1.5" aria-label="垂直对齐">
                    <IconButton size="sm" label="顶部对齐" title="顶部对齐" className={cn(darkButton, valign === "top" && darkActive)} onClick={() => applyTextFormat({ verticalAlign: "top" })}><TextVerticalAlignIcon position="top" /></IconButton>
                    <IconButton size="sm" label="垂直居中" title="垂直居中" className={cn(darkButton, valign === "middle" && darkActive)} onClick={() => applyTextFormat({ verticalAlign: "middle" })}><TextVerticalAlignIcon position="middle" /></IconButton>
                    <IconButton size="sm" label="底部对齐" title="底部对齐" className={cn(darkButton, valign === "bottom" && darkActive)} onClick={() => applyTextFormat({ verticalAlign: "bottom" })}><TextVerticalAlignIcon position="bottom" /></IconButton>
                  </div>
                  <div className="flex items-center gap-0.5 border-r border-ink-soft pr-1.5" aria-label="字体样式">
                    <IconButton size="sm" label="加粗" title="加粗" className={cn(darkButton, p.bold && darkActive)} onClick={() => applyTextFormat({ bold: !p.bold })}><Bold size={14} aria-hidden /></IconButton>
                    <IconButton size="sm" label="斜体" title="斜体" className={cn(darkButton, p.italic && darkActive)} onClick={() => applyTextFormat({ italic: !p.italic })}><Italic size={14} aria-hidden /></IconButton>
                    <IconButton size="sm" label="下划线" title="下划线" className={cn(darkButton, p.underline && darkActive)} onClick={() => applyTextFormat({ underline: !p.underline })}><Underline size={14} aria-hidden /></IconButton>
                    <IconButton size="sm" label="删除线" title="删除线" className={cn(darkButton, p.strikeThrough && darkActive)} onClick={() => applyTextFormat({ strikeThrough: !p.strikeThrough })}><Strikethrough size={14} aria-hidden /></IconButton>
                  </div>
                  <div className="flex items-center gap-1 pl-1.5" aria-label="字号">
                    <Type size={13} aria-hidden className="text-white/60" />
                    <Input size="sm" type="number" className="h-7 w-[54px] border-ink-soft bg-surface-muted px-1 text-center text-sm text-ink" min={8} max={120} value={p.fontSize ?? 18} aria-label="字号" onChange={(event) => applyTextFormat({ fontSize: Math.max(8, Math.min(120, Math.round(Number(event.target.value)) || 8)) })} />
                  </div>
                  <div className="flex items-center gap-0.5 pl-1.5" aria-label="尺寸模式">
                    <Button size="xs" variant="ghost" className={cn(darkButton, p.autoWidth && darkActive)} title="自动宽度：短文本贴合内容，长文本在限宽内自动换行" icon={<MoveHorizontal size={14} aria-hidden />} onClick={toggleTextAutoWidth}>自动宽度</Button>
                    <Button size="xs" variant="ghost" className={cn(darkButton, p.autoHeight && darkActive)} title="自动高度：框高跟随文字内容" icon={<MoveVertical size={14} aria-hidden />} onClick={toggleTextAutoHeight}>自动高度</Button>
                  </div>
                </div>
              );
            })() : null}
          </div>
          {!readOnly && selectedItemIds.length && !selectedFrameIds.length ? <div className="absolute bottom-3.5 right-3.5 z-[10020] flex items-center gap-0.5 rounded-md bg-ink-popover p-1 text-white shadow-lg"><span className="px-2 text-2xs text-white/85">已选 {selectedItemIds.length} 个</span><IconButton size="sm" label="置于顶层" title="置于顶层" className="text-white/85 hover:bg-white/10 hover:text-white" onClick={() => void updateSelected({ zIndex: topZ + 1 })}><ArrowUpToLine size={15} aria-hidden /></IconButton><IconButton size="sm" label="置于底层" title="置于底层" className="text-white/85 hover:bg-white/10 hover:text-white" onClick={() => void updateSelected({ zIndex: Math.max(0, bottomZ - 1) })}><ArrowDownToLine size={15} aria-hidden /></IconButton><IconButton size="sm" label="删除" title="删除" className="text-accent-light hover:bg-white/10" onClick={() => void deleteSelected()}><Trash2 size={15} aria-hidden /></IconButton></div> : null}
          {!readOnly && !selectedItemIds.length && selectedFrameIds.length ? <div className="absolute bottom-3.5 right-3.5 z-[10020] flex items-center gap-0.5 rounded-md bg-ink-popover p-1 text-white shadow-lg"><span className="px-2 text-2xs text-white/85">已选 {selectedFrameIds.length} 个 Frame</span><IconButton size="sm" label="删除选中的 Frame" title="删除选中的 Frame（Delete/Backspace）" className="text-accent-light hover:bg-white/10" onClick={() => deleteSelectedFrames()}><Trash2 size={15} aria-hidden /></IconButton></div> : null}
          {!readOnly && selectedItemIds.length && selectedFrameIds.length ? <div className="absolute bottom-3.5 right-3.5 z-[10020] flex items-center gap-0.5 rounded-md bg-ink-popover p-1 text-white shadow-lg"><span className="px-2 text-2xs text-white/85">已选 {selectedItemIds.length} 个 · {selectedFrameIds.length} 个 Frame</span><IconButton size="sm" label="删除选中的素材与 Frame" title="删除选中的素材与 Frame（Delete/Backspace）" className="text-accent-light hover:bg-white/10" onClick={() => deleteMixedSelection()}><Trash2 size={15} aria-hidden /></IconButton></div> : null}
          {frameMenu ? <div className="fixed z-[20000] min-w-[148px] rounded-sm border border-line-strong bg-white p-1 shadow-lg" role="menu" style={{ left: frameMenu.x, top: frameMenu.y }} onPointerDown={(event) => event.stopPropagation()}><MenuItem danger icon={<Trash2 size={14} aria-hidden />} onClick={() => requestFrameDeletion(frameMenu.frameId)}>删除 Frame</MenuItem></div> : null}
          {itemMenu ? <div className="fixed z-[20000] min-w-[148px] rounded-sm border border-line-strong bg-white p-1 shadow-lg" role="menu" style={{ left: itemMenu.x, top: itemMenu.y }} onPointerDown={(event) => event.stopPropagation()}><MenuItem danger icon={<Trash2 size={14} aria-hidden />} onClick={() => void deleteCanvasItems(selectedItemIds.includes(itemMenu.itemId) ? selectedItemIds : [itemMenu.itemId])}>删除</MenuItem></div> : null}
          {!readOnly ? (
            <div className="pointer-events-none absolute bottom-3 left-[calc(180px+50%)] z-[10010] -translate-x-1/2 rounded-sm border border-line bg-surface/90 px-2 py-1.5 text-2xs text-muted">V 选择 · T 文本 · R 矩形 · O 椭圆 · 隐藏标记 · 拖左侧素材到画板放置 · 拖标签批量插入 · 框选 · 空格 / 中键 + 拖动移动 Page · Ctrl+Z 撤销移动/删除 · 双指平移 · 滚轮 / 捏合缩放</div>
          ) : null}
          <div className="absolute bottom-3.5 left-3.5 z-[10010] flex h-6 w-6 items-center justify-center rounded-full border border-line bg-surface/90 shadow-sm">
            <SyncStatusDot status={sync.status} pending={sync.pending} onRetry={sync.retry} />
          </div>
        </div>
      ) : readOnly ? (
        <EmptyState compact className="min-h-[570px]" icon={<ImagePlus size={29} aria-hidden />} title="还没有画板" description="当前项目还没有创建自由画板。" />
      ) : <EmptyState compact className="min-h-[570px]" icon={<ImagePlus size={29} aria-hidden />} title="正在创建默认 Page" description="默认 Page 是一块空白无限画布，可从左侧把素材拖入。" />}

      {pendingCanvasDeletion ? (
        <DeletionToast
          label={`Page“${pendingCanvasDeletion.canvas.name}”`}
          seconds={pendingCanvasDeletion.seconds}
          onUndo={undoCanvasDeletion}
        />
      ) : null}
    </section>
  );
}
