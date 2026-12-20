import type { SelectHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "./cn";

export type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean };

/** Native keyboard behavior with the same surface, size and focus treatment as Input. */
export function Select({ className, invalid = false, disabled, children, ...rest }: SelectProps) {
  return (
    <div className="relative min-w-0">
      <select
        {...rest}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        className={cn(
          "h-9.5 w-full appearance-none rounded-sm border bg-white py-0 pl-2.5 pr-8 text-sm text-ink transition-colors",
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
          "disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-muted",
          invalid ? "border-danger-border focus-visible:outline-danger" : "border-line-strong",
          className,
        )}
      >{children}</select>
      <ChevronDown size={14} aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-faint" />
    </div>
  );
}
