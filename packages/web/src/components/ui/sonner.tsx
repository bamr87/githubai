// shadcn/ui Sonner (copied in). shadcn reads the theme from next-themes, which is not installed here: the shell's
// own resolved theme (app/theme.ts) is passed in, and the toasts take the console's roles.
import type * as React from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { useResolvedTheme } from "../../app/theme";

const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useResolvedTheme();
  return (
    <Sonner
      theme={theme}
      className="toaster group"
      style={
        {
          "--normal-bg": "var(--surface)",
          "--normal-text": "var(--ink)",
          "--normal-border": "var(--grid)",
        } as React.CSSProperties
      }
      {...props}
    />
  );
};

export { Toaster };
