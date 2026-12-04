import type { PetSlotTheme } from './petArchetypes';

export type GeminiEditionId = 'classic' | 'neon';

export interface VoxelColorSet {
  top: string;
  left: string;
  right: string;
  edge: string;
}

export interface GeminiEditionSpec {
  id: GeminiEditionId;
  name: string;
  shortName: string;
  selectorLabel: string;
  subtitle: string;
  description: string;
  accentColor: string;
  secondaryColor: string;
  particleColors: readonly [string, string, string, string, string];
  particleColorsSideB: readonly [string, string, string, string, string];
  voxelPalette: readonly [VoxelColorSet, VoxelColorSet, VoxelColorSet, VoxelColorSet];
  cannonStops: readonly [string, string, string, string];
  helixColors: readonly [string, string];
  glyphColors: readonly [string, string, string, string];
  ribbonStops: readonly [string, string, string, string];
  starFacetLight: string;
  starFacetMid: string;
  starFacetDeep: string;
  starFacetGold: string;
  puddleEyes: readonly [string, string];
  portalColors: { entry: string; exit: string; rim: string };
  slotTheme: PetSlotTheme;
}

export const DEFAULT_GEMINI_EDITION: GeminiEditionId = 'neon';

export const GEMINI_EDITIONS: readonly GeminiEditionSpec[] = [
  {
    id: 'neon',
    name: '双子星 · Gemini Neon 特供',
    shortName: 'Gemini Neon',
    selectorLabel: 'Gemini Neon 特供',
    subtitle: '铂银霓光 × 电光青 / 炽品红异色瞳',
    description:
      '专为 Gemini Neon 打造的旗舰特供猫娘：铂金银发梢渐变为电光青与炽品红，黑曜石机能风偶像套装配光纤星纹，全套纯粒子霓虹符阵、透明底电光青单眼瞄准眼球层与专属黑猫伙伴。',
    accentColor: '#00F0FF',
    secondaryColor: '#FF2A85',
    particleColors: ['#00F0FF', '#7DF9FF', '#FF2A85', '#A855F7', '#FFFFFF'],
    particleColorsSideB: ['#FF2A85', '#F472B6', '#00F0FF', '#C084FC', '#FFFFFF'],
    voxelPalette: [
      { top: '#CFFAFE', left: '#00F0FF', right: '#0284C7', edge: '#ECFEFF' },
      { top: '#E9D5FF', left: '#A855F7', right: '#6D28D9', edge: '#F5F3FF' },
      { top: '#FCE7F3', left: '#FF2A85', right: '#BE185D', edge: '#FFF1F2' },
      { top: '#E0F2FE', left: '#38BDF8', right: '#1D4ED8', edge: '#FFFFFF' },
    ],
    cannonStops: [
      'rgba(0, 240, 255, 0.58)',
      'rgba(168, 85, 247, 0.48)',
      'rgba(255, 42, 133, 0.56)',
      'rgba(125, 249, 255, 0.72)',
    ],
    helixColors: ['#00F0FF', '#FF2A85'],
    glyphColors: ['#7DF9FF', '#00F0FF', '#FF6EB4', '#FFFFFF'],
    ribbonStops: [
      'rgba(0, 240, 255, 0.72)',
      'rgba(168, 85, 247, 0.76)',
      'rgba(255, 42, 133, 0.82)',
      'rgba(224, 242, 254, 0.90)',
    ],
    starFacetLight: '#7DF9FF',
    starFacetMid: '#00F0FF',
    starFacetDeep: '#9333EA',
    starFacetGold: '#FF2A85',
    puddleEyes: ['rgba(0, 240, 255, 0.34)', 'rgba(255, 42, 133, 0.34)'],
    portalColors: { entry: '#FF2A85', exit: '#00F0FF', rim: '#E0F2FE' },
    slotTheme: {
      pendingPlaceholder: '+待霓织',
      activeActionLabel: 'Neon 棱镜光炮织码中',
      idlePhaseLabel: 'Neon 星浮 · 特供态',
      ctaStartLabel: '启动 Gemini Neon 织码',
      slotIdleClass: 'border-cyan-400/55 bg-cyan-500/12 text-cyan-200',
      slotActiveClass: 'border-cyan-300/90 bg-fuchsia-500/20 text-cyan-100 ring-1 ring-cyan-400/55',
      lineActiveBgClass: 'bg-cyan-500/[0.09]',
      queueActiveClass: 'text-cyan-300',
    },
  },
  {
    id: 'classic',
    name: '双子星芒 · 经典原版',
    shortName: '经典双子星',
    selectorLabel: '经典双子星',
    subtitle: '星夜蓝紫 × 莓红 / 琥珀金异色瞳',
    description:
      'Levity 二创经典蓝紫星夜猫娘：品红与琥珀金异色瞳配四芒星发饰，桌宠休闲反重力漂浮、中距变猫跃迁、码宠星穹符阵光炮全开。',
    accentColor: '#EC4899',
    secondaryColor: '#38BDF8',
    particleColors: ['#7DD3FC', '#A5B4FC', '#F9A8D4', '#FDE047', '#FFFFFF'],
    particleColorsSideB: ['#F9A8D4', '#FDE047', '#C4B5FD', '#FB7185', '#FFFFFF'],
    voxelPalette: [
      { top: '#BAE6FD', left: '#38BDF8', right: '#0284C7', edge: '#E0F2FE' },
      { top: '#C7D2FE', left: '#818CF8', right: '#4F46E5', edge: '#E0E7FF' },
      { top: '#FBCFE8', left: '#F472B6', right: '#DB2777', edge: '#FCE7F3' },
      { top: '#FEF08A', left: '#FBBF24', right: '#D97706', edge: '#FEF9C3' },
    ],
    cannonStops: [
      'rgba(56, 189, 248, 0.52)',
      'rgba(129, 140, 248, 0.44)',
      'rgba(236, 72, 153, 0.52)',
      'rgba(251, 191, 36, 0.65)',
    ],
    helixColors: ['#FEF08A', '#F472B6'],
    glyphColors: ['#FEF08A', '#7DD3FC', '#F9A8D4', '#FFFFFF'],
    ribbonStops: [
      'rgba(56, 189, 248, 0.65)',
      'rgba(129, 140, 248, 0.72)',
      'rgba(236, 72, 153, 0.78)',
      'rgba(251, 191, 36, 0.85)',
    ],
    starFacetLight: '#7DD3FC',
    starFacetMid: '#818CF8',
    starFacetDeep: '#EC4899',
    starFacetGold: '#FBBF24',
    puddleEyes: ['rgba(236, 72, 153, 0.24)', 'rgba(251, 191, 36, 0.26)'],
    portalColors: { entry: '#EC4899', exit: '#38BDF8', rim: '#FBBF24' },
    slotTheme: {
      pendingPlaceholder: '+待星织',
      activeActionLabel: '棱镜星芒织码中',
      idlePhaseLabel: '反重力星浮 · Side A',
      ctaStartLabel: '启动双子星织码',
      slotIdleClass: 'border-pink-400/50 bg-indigo-500/15 text-pink-200',
      slotActiveClass: 'border-pink-300/90 bg-indigo-500/25 text-sky-100 ring-1 ring-pink-400/50',
      lineActiveBgClass: 'bg-indigo-500/[0.10]',
      queueActiveClass: 'text-pink-300',
    },
  },
];

export function getGeminiEdition(id: GeminiEditionId): GeminiEditionSpec {
  return GEMINI_EDITIONS.find((e) => e.id === id) ?? GEMINI_EDITIONS[0];
}

export function parseGeminiEditionParam(param: string | null): GeminiEditionId {
  if (param === 'classic') return 'classic';
  if (param === 'neon') return 'neon';
  return DEFAULT_GEMINI_EDITION;
}
