const EFFORT_LEVELS: Record<string, { bars: number; color: string }> = {
  ultra: { bars: 5, color: "#ef4444" },
  max: { bars: 5, color: "#ec4899" },
  xhigh: { bars: 4, color: "#111827" },
  high: { bars: 3, color: "#374151" },
  medium: { bars: 2, color: "#64748b" },
  low: { bars: 1, color: "#94a3b8" },
  unrecorded: { bars: 0, color: "#cbd5e1" },
};

export function EffortSignalBars({ level }: { level: string }) {
  const cfg = EFFORT_LEVELS[level] || EFFORT_LEVELS.unrecorded;
  return (
    <span className={`effort-bars effort-${level}`} aria-hidden="true">
      {[1, 2, 3, 4, 5].map((i) => (
        <i
          key={i}
          style={{
            height: `${4 + i * 2}px`,
            opacity: i <= cfg.bars ? 1 : 0.22,
            background:
              level === "ultra" && i <= cfg.bars
                ? `linear-gradient(180deg, #f59e0b, #ef4444)`
                : level === "max" && i <= cfg.bars
                  ? "#ec4899"
                  : undefined,
          }}
        />
      ))}
    </span>
  );
}
