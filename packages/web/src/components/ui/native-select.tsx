// shadcn/ui NativeSelect (copied in): the browser's own <select>, styled, so a filter is a labelled control
// that works with a keyboard, a screen reader and a phone's picker without a popover.
import { ChevronDown } from "lucide-react";
import type * as React from "react";
import { cn } from "../../lib/utils";

function NativeSelect({ className, ...props }: React.ComponentProps<"select">) {
  return (
    <div data-slot="native-select-wrapper" className={cn("relative inline-flex min-w-0 max-w-full", className)}>
      <select
        data-slot="native-select"
        className="h-8 w-full min-w-0 appearance-none truncate rounded-md border border-grid bg-surface py-1 pr-8 pl-2.5 text-ink text-sm focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50"
        {...props}
      />
      <ChevronDown
        className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-ink-2"
        aria-hidden="true"
      />
    </div>
  );
}

export { NativeSelect };
