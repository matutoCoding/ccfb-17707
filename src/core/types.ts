// 全局领域类型定义 —— 所有模块共用

// ---------- 几何 ----------
export interface Pt {
  x: number;
  y: number;
}

export type Polygon = Pt[];

/** 带孔洞的多边形（外轮廓 + 孔洞），单位毫米 */
export interface Region {
  outer: Polygon;
  holes: Polygon[];
}

// ---------- 等级 / 部位 ----------
/** A=最优(显眼面) B=次显(外侧) C=内侧/遮挡 D=不可用(疵点区) */
export type Grade = 'A' | 'B' | 'C' | 'D';
export const GRADE_ORDER: Grade[] = ['A', 'B', 'C', 'D'];
/** 等级位掩码，栅格里按位存储一张皮上该格允许/实际等级 */
export const GRADE_BIT: Record<Grade, number> = { A: 1, B: 2, C: 4, D: 8 };
/** 某部位允许使用的最低等级：needGrade=B 表示该裁片只能落在 A/B 格 */
export function gradeAllows(needGrade: Grade, cellGrade: Grade): boolean {
  return GRADE_ORDER.indexOf(cellGrade) <= GRADE_ORDER.indexOf(needGrade);
}

export type SofaPart =
  | 'seat-front'      // 坐垫正面
  | 'back-front'      // 靠背正面
  | 'arm-top'         // 扶手面
  | 'arm-outside'     // 扶手外侧
  | 'apron-front'     // 前裙/正面围板
  | 'back-side'       // 靠背侧面
  | 'seat-side'       // 坐垫侧面
  | 'under-cushion'   // 座下/遮挡区
  | 'bottom';         // 底部/封底

export const PART_LABEL: Record<SofaPart, string> = {
  'seat-front': '坐垫面',
  'back-front': '靠背正面',
  'arm-top': '扶手面',
  'arm-outside': '扶手外侧',
  'apron-front': '前裙围板',
  'back-side': '靠背侧面',
  'seat-side': '坐垫侧面',
  'under-cushion': '座下遮挡',
  'bottom': '底部封底',
};

/** 各部位默认需要的皮面等级（显眼部位强制 A 级） */
export const PART_NEED_GRADE: Record<SofaPart, Grade> = {
  'seat-front': 'A',
  'back-front': 'A',
  'arm-top': 'A',
  'arm-outside': 'B',
  'apron-front': 'B',
  'back-side': 'C',
  'seat-side': 'C',
  'under-cushion': 'C',
  'bottom': 'D',
};

// ---------- 疵点 ----------
export type DefectType = 'scar' | 'hole' | 'wrinkle' | 'colordiff';
export const DEFECT_LABEL: Record<DefectType, string> = {
  scar: '疤痕',
  hole: '虫眼',
  wrinkle: '褶皱',
  colordiff: '色差',
};
/** 各类疵点默认判定等级（人工可改） */
export const DEFECT_DEFAULT_GRADE: Record<DefectType, Grade> = {
  scar: 'D',
  hole: 'D',
  wrinkle: 'C',
  colordiff: 'B',
};

export interface Defect {
  id: string;
  type: DefectType;
  grade: Grade;
  /** 毫米坐标多边形 */
  polygon: Polygon;
  /** 自动检测置信度 0~1，人工补画为 1 */
  confidence: number;
  note?: string;
}

// ---------- 批次 / 皮料 ----------
export interface Batch {
  id: string;
  name: string;
  supplier: string;
  createdAt: number;
  note?: string;
}

/** 标定板：画面中已知物理边长(mm)的方块 */
export interface Calibration {
  /** 标定板四角，像素坐标 */
  boardPx: Pt[];
  /** 标定板物理边长，mm */
  boardSizeMm: number;
  /** 毫米/像素（取标定板四边均值） */
  mmPerPx: number;
}

export interface Hide {
  id: string;
  batchId: string;
  name: string;
  createdAt: number;
  /** 扫描图（PNG），存 IndexedDB */
  imageName: string;
  imageWidthPx: number;
  imageHeightPx: number;
  calibration: Calibration;
  /** 皮身轮廓（毫米坐标，原点=图片左上角对应物理点） */
  outline: Polygon;
  /** 面积 mm²（由轮廓算） */
  areaMm2: number;
  /** 肚皮松（松弛区）轮廓，可为空 */
  belly: Polygon | null;
  /** 皮纹主方向（弧度，0=+x 向右） */
  grainAngle: number;
  defects: Defect[];
  /** 等级栅格元数据，栅格数据单独存 Blob（Uint8，每格 1 字节存 GRADE_BIT） */
  gradeGrid?: GradeGridMeta;
  inspected: boolean;
}

export interface GradeGridMeta {
  cellMm: number;
  cols: number;
  rows: number;
  originX: number;
  originY: number;
  blobName: string;
}

// ---------- 裁片 / 款式 ----------
/**
 * 旋转策略：
 *  locked  角度锁死（仅允许 rotation=0，配合 grainAngle 对齐皮纹）
 *  range   允许在 angleMin..angleMax 内离散取值
 *  free    任意角度（仍按角度步长离散）
 * 翻转允许时，额外生成镜像姿态（镜像后角度范围重新映射）
 */
export type RotationPolicy =
  | { kind: 'locked' }
  | { kind: 'range'; angleMinDeg: number; angleMaxDeg: number; stepDeg: number }
  | { kind: 'free'; stepDeg: number };

export interface PatternPiece {
  id: string;
  name: string;
  part: SofaPart;
  /** 需要的最低等级 */
  needGrade: Grade;
  /** 裁片外轮廓，毫米，逆时针；本地坐标系原点尽量靠近质心 */
  polygon: Polygon;
  /** 允许翻转（镜像） */
  allowFlip: boolean;
  rotation: RotationPolicy;
  /** 该裁片的纹路朝向（本地坐标系下的角度，弧度），与皮 grainAngle 对齐 */
  grainRefAngle: number;
  areaMm2: number;
}

export interface Pattern {
  id: string;
  name: string;
  createdAt: number;
  pieces: PatternPiece[];
  /** 整套沙发需要的份数（三人位=3 个坐垫等由 pieces 自身重复表达） */
  setName: string;
}

// ---------- 排料 ----------
export interface PlacedPiece {
  /** 对应 PatternPiece.id */
  pieceId: string;
  /** 运行时实例 id（同一裁片多份时区分） */
  instanceId: string;
  x: number;
  y: number;
  /** 弧度，相对裁片本地坐标的旋转 */
  rotation: number;
  flipped: boolean;
  /** 变换后的毫米多边形（冗余存，方便渲染与校验） */
  transformed: Polygon;
  valid: boolean;
  /** 无效原因，便于 UI 提示 */
  invalidReasons: string[];
}

export interface NestJob {
  id: string;
  name: string;
  hideId: string;
  patternId: string;
  createdAt: number;
  algorithm: 'greedy' | 'advanced';
  /** 栅格边长 mm */
  cellMm: number;
  timeBudgetMs: number;
  status: 'running' | 'done' | 'error';
}

export interface NestResult {
  jobId: string;
  version: number;
  /** 本次成功摆下的裁片 */
  placed: PlacedPiece[];
  /** 未能摆下的裁片实例 id */
  unplaced: string[];
  /** 皮面积 / 已用面积 / 利用率 */
  hideAreaMm2: number;
  usedAreaMm2: number;
  utilization: number;
  elapsedMs: number;
  algorithm: 'greedy' | 'advanced';
  note?: string;
}

// ---------- 统计 ----------
export interface SofaSetConsumption {
  patternId: string;
  hideCount: number;
  totalHideAreaMm2: number;
  totalUsedAreaMm2: number;
  wasteAreaMm2: number;
  overallUtilization: number;
  perHide: { hideId: string; utilization: number; usedAreaMm2: number; wasteAreaMm2: number }[];
}

// ---------- Worker 协议 ----------
export interface NestRequest {
  id: string;
  hide: Hide;
  gradeMask: Uint8Array;
  pieces: PatternPiece[];
  /** 每份裁片需要的实例数（instanceId -> pieceId 映射由引擎生成） */
  counts: Record<string, number>;
  algorithm: 'greedy' | 'advanced';
  cellMm: number;
  timeBudgetMs: number;
}

export interface NestProgress {
  phase: string;
  iteration: number;
  bestUtilization: number;
}

export type NestWorkerResponse =
  | { type: 'progress'; data: NestProgress }
  | { type: 'done'; data: NestResult }
  | { type: 'error'; message: string };
