// 青逝痕 Tenkinoko 制作
export const SHOP_SCENE_REASONS = {
  idle: '等待目标商品',
  capture: '等待游戏窗口提供新画面',
  popup: '弹窗遮挡，暂时避让',
  detail: '干员详情遮挡，暂时避让',
  broadcast: '回合切换中',
  scene: '等待备战画面',
  conflict: '画面位置有变化，正在复核原框位',
  fitting: '正在确认货架位置',
  'no-grid': '尚未确认货架，请展开商店并保留至少三张商品',
  'no-controls': '等待商店控件和商品重新出现',
  retained: '已按原框位核对剩余商品',
  visible: '货架已确认',
} as const;
export type ShopSceneReason = keyof typeof SHOP_SCENE_REASONS;

export function shopSceneReasonText(reason: unknown) {
  return typeof reason === 'string' && Object.prototype.hasOwnProperty.call(SHOP_SCENE_REASONS, reason)
    ? SHOP_SCENE_REASONS[reason as ShopSceneReason] : undefined;
}
