/**
 * 언급 차트의 "보관소 추정 | 실측" 경계 세로선 (lightweight-charts v5 series primitive).
 * 이슈 D1: 점선 두 개(추정·50일선)가 비슷해 보이던 문제 — 경계를 선 하나와 글자로 못박는다.
 */
import type {
  ISeriesPrimitive,
  SeriesAttachedParameter,
  IPrimitivePaneView,
  IPrimitivePaneRenderer,
  IChartApi,
  Time,
} from "lightweight-charts";

const PAD = 4;

/** 글자 왼쪽 x: 경계선 가운데 정렬, 차트 밖으로 잘리지 않게 [PAD, width-w-PAD] 로 당긴다. */
export function boundaryLabelLeft(x: number, labelW: number, width: number): number {
  const left = x - labelW / 2;
  return Math.max(PAD, Math.min(width - labelW - PAD, left));
}

/** "#rrggbb" / "#rrggbbaa" 에 알파를 곱해 rgba() 로. hex 가 아니면 그대로. */
export function withAlpha(color: string, a: number): string {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color.trim());
  if (!m) return color;
  const n = parseInt(m[1], 16);
  const base = m[2] ? parseInt(m[2], 16) / 255 : 1;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${(base * a).toFixed(2)})`;
}

interface Style {
  line: string;
  text: string;
  bg: string;
}

class BoundaryRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly _x: number, private readonly _label: string, private readonly _s: Style) {}
  draw(target: any): void {
    target.useBitmapCoordinateSpace((scope: any) => {
      const ctx = scope.context as CanvasRenderingContext2D;
      const pr = scope.horizontalPixelRatio as number;
      const vr = scope.verticalPixelRatio as number;
      const W = scope.bitmapSize.width as number;
      const H = scope.bitmapSize.height as number;
      const x = Math.round(this._x * pr) + 0.5;
      ctx.save();
      ctx.strokeStyle = this._s.line;
      ctx.lineWidth = Math.max(1, Math.round(pr));
      ctx.setLineDash([4 * pr, 3 * pr]);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
      ctx.setLineDash([]);
      if (this._label) {
        ctx.font = `${11 * vr}px system-ui, sans-serif`;
        const tw = ctx.measureText(this._label).width;
        const bw = tw + 8 * pr;
        const left = boundaryLabelLeft(x / pr, bw / pr, W / pr) * pr;
        const top = 4 * vr;
        const bh = 16 * vr;
        ctx.fillStyle = this._s.bg;
        ctx.fillRect(left, top, bw, bh);
        ctx.fillStyle = this._s.text;
        ctx.textBaseline = "middle";
        ctx.fillText(this._label, left + 4 * pr, top + bh / 2);
      }
      ctx.restore();
    });
  }
}

class BoundaryPaneView implements IPrimitivePaneView {
  time: number | null = null;
  label = "";
  constructor(private readonly _chart: IChartApi, public style: Style) {}
  zOrder() {
    return "top" as const;
  }
  renderer(): IPrimitivePaneRenderer | null {
    if (this.time == null) return null;
    const x = this._chart.timeScale().timeToCoordinate(this.time as Time);
    if (x === null) return null;
    return new BoundaryRenderer(x, this.label, this.style);
  }
}

export class BoundaryPrimitive implements ISeriesPrimitive {
  private _chart: IChartApi | null = null;
  private _view: BoundaryPaneView | null = null;
  constructor(private _style: Style) {}
  attached(param: SeriesAttachedParameter): void {
    this._chart = param.chart;
    this._view = new BoundaryPaneView(param.chart, this._style);
  }
  detached(): void {
    this._chart = null;
    this._view = null;
  }
  paneViews(): readonly IPrimitivePaneView[] {
    return this._view ? [this._view] : [];
  }
  updateAllViews(): void {}
  /** 경계 시각(unix 초)과 글자. time=null 이면 지운다. */
  set(time: number | null, label = ""): void {
    if (this._view) {
      this._view.time = time;
      this._view.label = label;
    }
    this._chart?.applyOptions({});
  }
  setStyle(s: Style): void {
    this._style = s;
    if (this._view) this._view.style = s;
    this._chart?.applyOptions({});
  }
}
