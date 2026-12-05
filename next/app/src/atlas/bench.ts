import { useEffect } from 'react';
import { useFrameCallback, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import type { AtlasView } from '@plyr/next-core/atlas/view';
import { zoomAbout } from './camera';

const SECONDS = 8;

/** frame-time summary of one bench run, logged as `[atlas-bench] {...}` */
export function summarize(deltas: number[]) {
  const sorted = [...deltas].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const total = deltas.reduce((a, b) => a + b, 0);
  return {
    frames: deltas.length,
    fps: Math.round((deltas.length / total) * 1000 * 10) / 10,
    p50: Math.round(at(0.5) * 10) / 10,
    p95: Math.round(at(0.95) * 10) / 10,
    max: Math.round(at(1) * 10) / 10,
    over25ms: deltas.filter(d => d > 25).length,
    over50ms: deltas.filter(d => d > 50).length
  };
}

const report = (deltas: number[]) => console.log(`[atlas-bench] ${JSON.stringify(summarize(deltas))}`);

/**
 * A scripted pinch for profiling: twice in to 8x and back out about a point off centre, drifting,
 * driven on the UI thread the way fingers drive it, while each frame's interval is recorded there.
 */
export function useAtlasBench(on: boolean, cam: { zoom: SharedValue<number>; panX: SharedValue<number>; panY: SharedValue<number>; width: number; height: number; done: () => void }) {
  const { zoom, panX, panY, width, height, done } = cam;
  const start = useSharedValue<{ view: AtlasView; t0: number } | null>(null);
  const deltas = useSharedValue<number[]>([]);
  const frame = useFrameCallback(info => {
    'worklet';
    if (!start.value) start.value = { view: { zoom: zoom.value, panX: panX.value, panY: panY.value }, t0: info.timestamp };
    const t = (info.timestamp - start.value.t0) / 1000;
    if (info.timeSincePreviousFrame !== null && t > 0) deltas.value.push(info.timeSincePreviousFrame);
    const f = 8 ** (Math.sin((Math.PI * Math.min(t, SECONDS)) / (SECONDS / 2)) ** 2);
    const v = zoomAbout(start.value.view, f, width * 0.45 + 30 * Math.sin(t), height * 0.5 + 20 * Math.cos(t), width, height);
    zoom.value = v.zoom;
    panX.value = v.panX;
    panY.value = v.panY;
    if (t >= SECONDS) {
      scheduleOnRN(report, deltas.value);
      scheduleOnRN(done);
      start.value = null;
      deltas.value = [];
    }
  }, false);
  useEffect(() => {
    if (!on) return;
    // let the opening view draw and the faces start loading first
    const id = setTimeout(() => frame.setActive(true), 2500);
    const stop = setTimeout(() => frame.setActive(false), 2500 + SECONDS * 1000 + 200);
    return () => { clearTimeout(id); clearTimeout(stop); frame.setActive(false); };
  }, [on, frame]);
}
