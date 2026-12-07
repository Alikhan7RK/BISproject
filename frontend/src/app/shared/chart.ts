// Chart.js helpers shared by the dashboard (weekly bars) and the analytics page (line + donut).
import { Chart, ChartType, Plugin, registerables } from 'chart.js';

Chart.register(...registerables); // enable all Chart.js chart types (bar, line, doughnut, ...)

/** Reads a CSS variable of the current theme (styles.scss), e.g. css('--accent'). */
export function css(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** '#1f6b45' + 0.2 -> 'rgba(31, 107, 69, 0.2)'. Canvas cannot use CSS variables, so we convert. */
export function withAlpha(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Same font as the rest of the UI. */
export const CHART_FONT = { family: 'Inter, system-ui, sans-serif', size: 12 };

// Translation keys for day names; index = Date.getDay() (0 = Sunday)
export const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => `dashboard.weekdays.${d}`);

/** "2026-12-07" -> Date in the browser's time zone (new Date('2026-12-07') would be UTC midnight). */
export function parseDay(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/**
 * Small Chart.js plugin: draws the daily goal as a dashed horizontal line across the WHOLE chart
 * area (left edge to right edge). A normal line dataset would start and end in the middle of
 * the first and last bars. datasetIndex = the empty legend-only dataset that can hide the line.
 */
export function goalLinePlugin<T extends ChartType>(goal: number, datasetIndex: number, color: string): Plugin<T> {
  return {
    id: 'goalLine',
    afterDatasetsDraw(chart) {
      if (!chart.isDatasetVisible(datasetIndex)) return; // hidden via the legend
      const { ctx, chartArea } = chart;
      const y = chart.scales['y'].getPixelForValue(goal);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(chartArea.left, y);
      ctx.lineTo(chartArea.right, y);
      ctx.stroke();
      ctx.restore();
    },
  };
}
