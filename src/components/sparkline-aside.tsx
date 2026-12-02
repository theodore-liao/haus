"use client";

import { useId, useMemo } from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, YAxis } from "recharts";
import { Delta } from "@/components/money";
import { Chip, ChipGroup, useSparkRange } from "@/components/chart-range";
import { formatMoney } from "@/lib/format";
import { lastRange, SPARK_RANGES, sparkLabel, type SparkPoint } from "@/lib/sparkline";

/** The summary card's right side on Stocks and Crypto: a small line, with chips for 1m, 3m, 6m, and 1y. */
export function SparklineAside({ points }: { points: SparkPoint[] }) {
  const id = useId().replace(/:/g, "");
  const [range, setRange] = useSparkRange();
  const spark = useMemo(() => lastRange(points, range), [points, range]);
  const label = sparkLabel(range);
  const chips = (
    <ChipGroup>
      {SPARK_RANGES.map((key) => (
        <Chip key={key} active={range === key} onClick={() => setRange(key)}>
          {key}
        </Chip>
      ))}
    </ChipGroup>
  );
  if (spark.points.length < 2) {
    return (
      <div className="sparkline-aside">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="kicker">{label}</span>
          {chips}
        </div>
        <div className="sparkline-placeholder mt-2 h-20 sm:h-24">The line appears once a few days of prices are stored.</div>
      </div>
    );
  }
  const up = (spark.change ?? 0) >= 0;
  // Pad the scale to at least ±1% of the value, so a quiet month reads as quiet instead of as peaks.
  const values = spark.points.map((p) => p.value);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = Math.max((hi - lo) * 0.1, hi * 0.01);
  const color = up ? "var(--positive)" : "var(--negative)";
  return (
    <div className="sparkline-aside">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="kicker">{label}</span>
        {chips}
      </div>
      <div className="mt-1 text-sm">
        <Delta value={spark.change} pct={spark.pct} />
      </div>
      <div className="mt-2 h-20 w-full sm:h-24">
        <ResponsiveContainer>
          <AreaChart data={spark.points} margin={{ top: 4, right: 2, bottom: 2, left: 2 }}>
            <defs>
              <linearGradient id={`spark-${id}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity={0.35} />
                <stop offset="100%" stopColor={color} stopOpacity={0} />
              </linearGradient>
            </defs>
            <YAxis hide domain={[lo - pad, hi + pad]} />
            <Tooltip
              cursor={{ stroke: "rgba(148,163,184,0.35)" }}
              formatter={(v) => [<span key="v" className="money">{formatMoney(Number(v))}</span>, "Value"]}
              labelFormatter={(_, p) => {
                const d = p?.[0]?.payload?.date as string | undefined;
                return d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
              }}
              contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }}
            />
            <Area type="monotone" dataKey="value" stroke={color} strokeWidth={2} fill={`url(#spark-${id})`} dot={false} isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
