/**
 * 返回有序 id 列表中 anchor 到 target 的闭区间（含两端）。
 * 任一 id 不在列表里时返回 null，调用方退回普通单击逻辑。
 */
export function rangeBetweenIds(ids: readonly string[], anchorId: string | null, targetId: string): string[] | null {
  if (!anchorId) return null;
  const from = ids.indexOf(anchorId);
  const to = ids.indexOf(targetId);
  if (from < 0 || to < 0) return null;
  return ids.slice(Math.min(from, to), Math.max(from, to) + 1);
}
