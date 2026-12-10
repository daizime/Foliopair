/** 计算与原文顶部工具栏/通知条对齐的译文顶部占位高度；当原文栏处于隐藏或折叠状态时返回 0，避免折行撑出顶部白条。 */
export function computeHeaderOffsetPx(
  containerRect: { width: number; height: number; top: number },
  bodyTop: number,
  containerStyle: { display: string; visibility: string; opacity: string }
): number {
  if (
    containerRect.width <= 2 ||
    containerRect.height <= 2 ||
    containerStyle.display === 'none' ||
    containerStyle.visibility === 'hidden'
  ) {
    return 0
  }
  const opacity = Number.parseFloat(containerStyle.opacity)
  if (Number.isFinite(opacity) && opacity <= 0.01) {
    return 0
  }
  return Math.max(0, Math.round(bodyTop - containerRect.top))
}
