/** 与 Tone UI Audio Player 相同的 32 段默认波形振幅（归一化 0.12–1） */
export const TONE_DEFAULT_PEAKS: readonly number[] = [
  0.28, 0.44, 0.62, 0.38, 0.76, 0.92, 0.58, 0.46, 0.84, 0.7, 0.52, 0.95, 0.78, 0.42, 0.64, 0.88,
  0.54, 0.36, 0.74, 0.9, 0.66, 0.48, 0.82, 0.6, 0.38, 0.72, 0.86, 0.5, 0.4, 0.68, 0.56, 0.32,
];

/** 按条目 id 生成稳定波形：同一集每次渲染形状一致，不同集有区分 */
export function buildPodcastPeaks(seed: string, count = 32): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const peaks: number[] = [];
  for (let i = 0; i < count; i += 1) {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    const noise = ((h >>> 0) % 1000) / 1000;
    const arch = Math.sin((i / Math.max(1, count - 1)) * Math.PI);
    const amp = 0.3 + noise * 0.42 + arch * 0.26;
    peaks.push(Number(Math.min(1, Math.max(0.16, amp)).toFixed(3)));
  }
  return peaks;
}

