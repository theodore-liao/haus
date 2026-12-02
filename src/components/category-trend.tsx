"use client";

import { Bar, Rectangle, type BarShapeProps, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { colorFor } from "@/lib/category-colors";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { TrendPoint } from "@/lib/spend-compare";

const AXIS = { fontSize: 11, fill: "#8fa0b8", fontFamily: "var(--font-geist-sans)" };
const FOREGROUND = "#eef3f9";
const GRID = "rgba(148,163,184,0.12)";

/** One category's spend per month. The open month is faded because it is not over yet. */
export function CategoryTrendChart({
  category,
  data,
  selected = null,
  onSelect,
}: {
  category: string;
  data: TrendPoint[];
  /** The month (YYYY-MM) picked to look at, if any. Other months are dimmed. */
  selected?: string | null;
  /** Makes the bars clickable: called with the month, or null when the picked month is clicked again. */
  onSelect?: (month: string | null) => void;
}) {
  const complete = data.filter((d) => !d.partial);
  const average = complete.length ? complete.reduce((s, d) => s + d.value, 0) / complete.length : null;
  const color = colorFor(category);
  const pick = (month: string) => onSelect?.(month === selected ? null : month);
  return (
    <div>
      <div className="footnote mb-1 flex flex-wrap justify-between gap-2">
        <span>By month</span>
        {average != null ? (
          <span>
            Average <span className="money num">{formatMoney(average)}</span> a month
          </span>
        ) : null}
      </div>
      <div className={cn("h-36 w-full", onSelect && "cursor-pointer")}>
        <ResponsiveContainer>
          <BarChart
            data={data}
            margin={{ top: 6, right: 4, left: 0, bottom: 0 }}
          >
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis
              dataKey="label"
              tick={
                onSelect ? (
                  <MonthTick data={data} selected={selected} onPick={pick} />
                ) : (
                  AXIS
                )
              }
              axisLine={false}
              tickLine={false}
              interval={0}
            />
            <YAxis
              tick={{ ...AXIS, className: "money" }}
              axisLine={false}
              tickLine={false}
              width={56}
              tickFormatter={(v) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(v)}
            />
            {average != null ? <ReferenceLine y={average} stroke="rgba(203,184,146,0.7)" strokeDasharray="4 3" /> : null}
            <Tooltip
              cursor={{ fill: "rgba(148,163,184,0.08)" }}
              content={({ active, payload }) => {
                const p = payload?.[0]?.payload as TrendPoint | undefined;
                if (!active || !p) return null;
                return (
                  <div className="rounded-md border border-border bg-card-elevated px-3 py-2 text-xs">
                    <div className="mb-1 text-muted-foreground">
                      {p.label}
                      {p.partial ? " (so far)" : ""}
                    </div>
                    <div className="num money">{formatMoney(p.value)}</div>
                  </div>
                );
              }}
            />
            <Bar
              dataKey="value"
              radius={[3, 3, 0, 0]}
              isAnimationActive={false}
              {...(onSelect
                ? {
                    shape: (bar: BarShapeProps) => <PickableBar {...bar} onPick={pick} />,
                  }
                : {})}
            >
              {data.map((d) => (
                <Cell
                  key={d.month}
                  fill={color}
                  fillOpacity={selected && selected !== d.month ? 0.2 : d.partial ? 0.4 : 0.9}
                  stroke={selected === d.month ? FOREGROUND : "none"}
                  strokeWidth={selected === d.month ? 1.5 : 0}
                />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** A month label under its bar. With a click handler it is a button, so the keyboard can pick a month too. */
function MonthTick({
  x,
  y,
  index,
  payload,
  data,
  selected,
  onPick,
}: {
  x?: number;
  y?: number;
  index?: number;
  payload?: { value: string };
  data: TrendPoint[];
  selected: string | null;
  onPick: (month: string) => void;
}) {
  const point = index != null ? data[index] : undefined;
  if (!point) return null;
  const on = selected === point.month;
  return (
    <g
      transform={`translate(${x},${y})`}
      role="button"
      tabIndex={0}
      aria-pressed={on}
      aria-label={`${point.label}${point.partial ? " so far" : ""}: show this month's transactions`}
      className="group cursor-pointer outline-none"
      onClick={() => onPick(point.month)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onPick(point.month);
        }
      }}
    >
      <rect x={-18} y={-2} width={36} height={20} rx={4} className="fill-transparent group-focus-visible:stroke-[var(--ring)]" />
      <text
        x={0}
        y={12}
        textAnchor="middle"
        style={{ fontSize: AXIS.fontSize, fontFamily: AXIS.fontFamily }}
        className={cn(on && "font-semibold")}
        fill={on ? FOREGROUND : AXIS.fill}
      >
        {payload?.value}
      </text>
    </g>
  );
}

function PickableBar({ onPick, ...bar }: BarShapeProps & { onPick: (month: string) => void }) {
  const month = (bar.payload as TrendPoint | undefined)?.month;
  const x = Number(bar.x);
  const width = Number(bar.width);
  const floor = Number(bar.y) + Number(bar.height);
  return (
    <g className="cursor-pointer" onClick={() => month && onPick(month)}>
      {/* The month's whole column is the click target, so a short or empty bar can be picked too. */}
      {Number.isFinite(x) && Number.isFinite(width) && Number.isFinite(floor) ? (
        <rect x={x} y={0} width={width} height={Math.max(floor, 0)} fill="transparent" />
      ) : null}
      <Rectangle {...bar} radius={[3, 3, 0, 0]} />
    </g>
  );
}
