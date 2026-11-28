/**
 * 行動選択の単位となる「選択肢 (option)」。各選択肢は数秒続く行動方針で、
 * 終了条件を満たすと次の選択が行われる。運動の実行は Body が担う。
 */
export const OPTION_IDS = [
  'eat_visible', // 見えている餌へ向かう
  'recall_food', // 作業記憶にある (今は見えない) 餌へ向かう
  'forage_site', // 長期記憶で餌が多かった場所へ向かう
  'follow_scent', // 匂いの勾配を登る
  'explore', // 新規性の高い場所へ向かう
  'scan', // その場で首を振って見回す
  'rest', // 休む (代謝が下がる)
] as const;

export type OptionId = (typeof OPTION_IDS)[number];

export const OPTION_LABELS: Record<OptionId, string> = {
  eat_visible: '見えているターゲットへ',
  recall_food: '記憶したターゲットへ',
  forage_site: '見つけたことのある区域へ',
  follow_scent: '匂いを追う',
  explore: '探索',
  scan: '見回す',
  rest: '休む',
};

export const OPTION_INDEX: Record<OptionId, number> = Object.fromEntries(
  OPTION_IDS.map((id, i) => [id, i]),
) as Record<OptionId, number>;

/** 各選択肢のタイムアウト (秒) */
export const OPTION_TIMEOUT: Record<OptionId, number> = {
  eat_visible: 8,
  recall_food: 12,
  forage_site: 15,
  follow_scent: 2.5,
  explore: 10,
  scan: 1.6,
  rest: 2.5,
};
