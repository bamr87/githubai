// A row of toggle buttons where one is on (the console's SegmentedControl): each a real button that says whether it
// is pressed, so a keyboard and a screen reader use it like any other control, and it wraps at 360 px.
import { cn } from "../lib/utils";

export interface SegmentOption<V extends string> {
  value: V;
  label: string;
}

export function Segmented<V extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  /** What the group chooses, for a screen reader. */
  label: string;
  value: V;
  options: readonly SegmentOption<V>[];
  onChange: (value: V) => void;
  className?: string;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of toggle buttons, not a form fieldset
    <div
      role="group"
      aria-label={label}
      className={cn("inline-flex max-w-full flex-wrap gap-1 rounded-lg bg-panel p-1", className)}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={cn(
              "h-7 whitespace-nowrap rounded-md border border-transparent px-2.5 text-ink text-sm hover:bg-surface/60",
              on && "border-grid bg-surface font-medium shadow-sm",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
