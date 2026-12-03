// shadcn/ui Badge (copied in), on the console's roles. A tone badge is an edge and a glyph in the tone with the
// label in ink, so its meaning never rests on colour alone and its text keeps AA contrast on any surface.
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "../../lib/utils";

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-md border px-2 py-0.5 font-medium text-xs transition-colors focus-visible:outline-2 focus-visible:outline-accent [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default: "border-transparent bg-panel text-ink",
        secondary: "border-transparent bg-panel text-ink-2",
        outline: "border-grid text-ink-2",
        good: "border-good text-ink",
        warn: "border-warning text-ink",
        crit: "border-critical text-ink",
        info: "border-accent text-ink",
        highlight: "border-highlight text-ink",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Badge({
  className,
  variant,
  asChild = false,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "span";
  return <Comp data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
