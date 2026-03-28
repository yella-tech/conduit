import type { ComponentChildren } from 'preact'

export function ChartCard({
  title,
  legend,
  labels,
  children,
}: {
  title: string
  legend?: Array<{ color: string; label: string }>
  labels?: string[]
  children: ComponentChildren
}) {
  return (
    <div class="connector-chart-card">
      <div class="connector-chart-head">
        <span class="label">{title}</span>
        {legend && legend.length > 0 && (
          <div class="connector-chart-legend">
            {legend.map((entry) => (
              <span class="connector-chart-legend-item" key={entry.label}>
                <span class="connector-chart-swatch" style={`background:${entry.color}`}></span>
                {entry.label}
              </span>
            ))}
          </div>
        )}
      </div>
      <div class="connector-chart-body">{children}</div>
      {labels && labels.length > 0 && (
        <div class="connector-chart-footer">
          {labels.map((label, index) => (
            <span key={`${label}-${index}`}>{label}</span>
          ))}
        </div>
      )}
    </div>
  )
}

export function buildLinePoints(values: Array<number | null>, width: number, height: number, paddingX: number, paddingTop: number, paddingBottom: number, maxValue: number): string {
  const chartWidth = width - paddingX * 2
  const chartHeight = height - paddingTop - paddingBottom
  const lastIndex = Math.max(values.length - 1, 1)
  return values
    .map((value, index) => {
      if (value === null) return null
      const x = paddingX + (chartWidth * index) / lastIndex
      const y = paddingTop + chartHeight - (value / maxValue) * chartHeight
      return `${x},${y}`
    })
    .filter((point): point is string => point !== null)
    .join(' ')
}
