// Is a model up to Code mode? Coding agents need a model that follows tool-call formats reliably; below roughly 7B
// parameters most don't (Llama 3.2 MoE scored 0/10 on Cruz-Vibe's benchmark, Gemma 12B 10/10). A benchmark you ran
// beats any guess from the size, so a measured score decides first.
import type { ModelInfo } from '../types';

export type BenchScore = { model: string; passed: number; total: number; passRate: number; startedAt: string };
export type Fitness = { level: 'good' | 'weak' | 'unknown'; reason: string };

/** Billions of parameters from Ollama's "12.2B", "8x7B", "135M" or, failing that, the model's name ("qwen3:4b"). */
export function paramsB(m: Pick<ModelInfo, 'id' | 'params'>): number | null {
  const s = (m.params ?? '').trim();
  const moe = s.match(/^(\d+)x(\d+(?:\.\d+)?)\s*B/i);
  if (moe) return Number(moe[1]) * Number(moe[2]);
  const b = s.match(/(\d+(?:\.\d+)?)\s*([BM])\b/i);
  if (b) return Number(b[1]) / (b[2].toUpperCase() === 'M' ? 1000 : 1);
  const n = m.id.toLowerCase().replace(/:latest$/, '').match(/(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)b(?![a-z])/);
  return n ? Number(n[1]) : null;
}

const same = (a: string, b: string) => a.replace(/:latest$/, '') === b.replace(/:latest$/, '');

export function codeFitness(model: Pick<ModelInfo, 'id' | 'params'> | undefined, scores: BenchScore[] = []): Fitness {
  if (!model || model.id === '@auto' || model.id === 'auto') return { level: 'unknown', reason: '' };
  const last = scores.filter((s) => same(s.model, model.id) && s.total > 0).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  if (last) {
    const score = `${last.passed}/${last.total} on Cruz-Vibe’s coding benchmark`;
    if (last.passRate < 0.5) return { level: 'weak', reason: `It scored ${score}.` };
    if (last.passRate >= 0.8) return { level: 'good', reason: `It scored ${score}.` };
  }
  const b = paramsB(model);
  if (b !== null && b < 7) return { level: 'weak', reason: `At ${b < 1 ? `${Math.round(b * 1000)}M` : `${+b.toFixed(1)}B`} parameters it’s small for coding: models this size often get file edits and commands wrong.` };
  return { level: b === null ? 'unknown' : 'good', reason: '' };
}
