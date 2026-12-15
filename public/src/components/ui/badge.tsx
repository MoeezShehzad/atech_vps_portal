import * as React from "react";
import { cn } from "../../lib/utils";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: "default" | "success" | "warning" | "secondary" | "destructive";
}

const badgeVariants: Record<NonNullable<BadgeProps["variant"]>, string> = {
  default: "bg-[#3b82f6]/15 text-blue-400 border-[#3b82f6]/30",
  success: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  warning: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  secondary: "bg-slate-800 text-slate-300 border-slate-700",
  destructive: "bg-rose-500/15 text-rose-400 border-rose-500/30",
};

/**
 * shadcn/ui-styled Badge primitive for status indicators and tags.
 */
export function Badge({
  className,
  variant = "default",
  ...props
}: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-tight transition-colors",
        badgeVariants[variant],
        className
      )}
      {...props}
    />
  );
}
