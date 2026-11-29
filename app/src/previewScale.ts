/** 图片缩放系数的取值范围。 */
export const PREVIEW_SCALE_MIN = 0.5;
export const PREVIEW_SCALE_MAX = 2;
/** 未设置过时统一使用 100%，不再按视口自动分档。 */
export const PREVIEW_SCALE_DEFAULT = 1;

const SCALE_STORAGE_KEY = "artdatabase:preview-scale:v3";
const LEGACY_V2_SCALE_KEY = "artdatabase:preview-scale:v2";
const LEGACY_V1_SCALE_KEY = "artdatabase:preview-asset-scale:v1";

export function clampPreviewScale(value: number) {
  return Math.min(PREVIEW_SCALE_MAX, Math.max(PREVIEW_SCALE_MIN, value));
}

function validScale(value: number): number | null {
  return Number.isFinite(value) && value >= PREVIEW_SCALE_MIN && value <= PREVIEW_SCALE_MAX ? value : null;
}

/** v3 只存纯数值；旧 v2 是 {mode,value}，旧 v1 是裸数值。 */
function parseCurrentScale(raw: string | null): number | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text || text.startsWith("{")) return null;
  return validScale(Number(text));
}

function parseV2Scale(raw: string | null): number | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const mode = (parsed as { mode?: unknown }).mode;
    if (mode === "auto") return PREVIEW_SCALE_DEFAULT;
    if (mode !== "manual") return null;
    const rawValue = (parsed as { value?: unknown }).value;
    return validScale(typeof rawValue === "number" ? rawValue : Number(rawValue));
  } catch {
    return null;
  }
}

function parseV1Scale(raw: string | null): number | null {
  if (raw === null) return null;
  const value = Number(raw);
  return validScale(value);
}

/**
 * 解析图片缩放系数：v3 优先；旧 v2 的 manual 值保留，auto 统一回落到 100%；
 * 再旧 v1 的合法手动值保留。任何缺失/损坏都回到默认 100%。
 */
export function parsePreviewScale(stored: string | null, legacyV2: string | null, legacyV1: string | null): number {
  return parseCurrentScale(stored) ?? parseV2Scale(legacyV2) ?? parseV1Scale(legacyV1) ?? PREVIEW_SCALE_DEFAULT;
}

export function readPreviewScale(): number {
  try {
    return parsePreviewScale(
      window.localStorage.getItem(SCALE_STORAGE_KEY),
      window.localStorage.getItem(LEGACY_V2_SCALE_KEY),
      window.localStorage.getItem(LEGACY_V1_SCALE_KEY),
    );
  } catch {
    return PREVIEW_SCALE_DEFAULT;
  }
}

export function writePreviewScale(value: number) {
  try {
    window.localStorage.setItem(SCALE_STORAGE_KEY, String(clampPreviewScale(value)));
  } catch {
    // 本地偏好可选，写入失败不影响当前会话。
  }
}
