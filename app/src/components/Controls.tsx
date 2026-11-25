import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown, Search, X } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type AriaAttributes,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "text";
  size?: "default" | "compact";
  shape?: "pill" | "control";
  danger?: boolean;
}

export function Button({
  variant = "primary",
  size = "default",
  shape = "pill",
  danger = false,
  className,
  type = "button",
  ...rest
}: ButtonProps) {
  const base = variant === "text" ? "text-button" : variant;
  const classes = [
    base,
    size === "compact" && variant !== "text" ? "compact" : "",
    shape === "control" && variant !== "text" ? "control" : "",
    danger && variant === "text" ? "danger" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return <button type={type} className={classes} {...rest} />;
}

export interface TabOption<T extends string = string> {
  value: T;
  label: string;
}

export function SegmentedTabs<T extends string = string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: T;
  options: TabOption<T>[];
  onChange: (next: T) => void;
  disabled?: boolean;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  const moveFocus = (nextIndex: number) => {
    const opt = options[nextIndex];
    if (!opt || disabled) return;
    onChange(opt.value);
    const tabs = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs?.[nextIndex]?.focus();
  };

  return (
    <div ref={listRef} className="segments" role="tablist" aria-label={label}>
      {options.map((opt, index) => {
        const selected = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            disabled={disabled}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") {
                e.preventDefault();
                moveFocus((index + 1) % options.length);
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                moveFocus((index - 1 + options.length) % options.length);
              } else if (e.key === "Home") {
                e.preventDefault();
                moveFocus(0);
              } else if (e.key === "End") {
                e.preventDefault();
                moveFocus(options.length - 1);
              }
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export interface ChipOption<T extends string = string> {
  value: T;
  label: string;
  count?: number;
}

export function FilterChips<T extends string = string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ChipOption<T>[];
  onChange: (next: T) => void;
}) {
  return (
    <div className="chips" role="radiogroup" aria-label={label}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="radio"
          aria-checked={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
          {opt.count !== undefined && <span>{opt.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function SearchBar({
  id,
  label,
  value,
  onChange,
  placeholder = "Search",
  clearLabel = "Clear search",
}: {
  id?: string;
  label?: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  clearLabel?: string;
}) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <div className="searchbar">
      <Search size={18} aria-hidden="true" />
      <input
        id={inputId}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label ?? placeholder}
        autoComplete="off"
        spellCheck={false}
      />
      {value && (
        <button
          type="button"
          className="clear"
          aria-label={clearLabel}
          onClick={() => onChange("")}
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function ToggleSwitch({
  id,
  checked,
  onChange,
  label,
}: {
  id?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <label className="setting" htmlFor={inputId}>
      <span>{label}</span>
      <input
        id={inputId}
        className="switch"
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

export interface SelectOption<T extends string | number = string> {
  value: T;
  label: ReactNode;
}

/** Custom accessible select using @base-ui/react/select (never native <select>). */
export function Select<T extends string | number = string>({
  id,
  label,
  value,
  options,
  onChange,
  appearance = "control",
  hideLabel = false,
  disabled = false,
  placeholder,
  className,
  ...aria
}: {
  id?: string;
  label: string;
  value: T | null;
  options: readonly SelectOption<T>[];
  onChange: (next: NoInfer<T>) => void;
  appearance?: "control" | "inline" | "pill";
  hideLabel?: boolean;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
} & Pick<AriaAttributes, "aria-invalid" | "aria-describedby">) {
  const autoId = useId();
  const triggerId = id ?? `${autoId}-trigger`;
  const labelId = `${triggerId}-label`;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const positioner = useRef<HTMLDivElement>(null);
  const triggerClass =
    appearance === "inline"
      ? "select-trigger inline"
      : appearance === "pill"
        ? "select-trigger pill"
        : "select-trigger";

  useLayoutEffect(() => {
    const element = positioner.current;
    if (open) element?.showPopover?.();
    else element?.hidePopover?.();
  }, [open]);

  return (
    <div
      className={
        appearance === "pill"
          ? `select-inline${className ? ` ${className}` : ""}`
          : `field${className ? ` ${className}` : ""}`
      }
    >
      <label id={labelId} htmlFor={triggerId} className={hideLabel ? "sr-only" : "field-label"}>
        {label}
      </label>
      <BaseSelect.Root<T>
        modal={false}
        open={open}
        onOpenChange={setOpen}
        value={value}
        items={options}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <BaseSelect.Trigger
          ref={trigger}
          id={triggerId}
          aria-labelledby={labelId}
          className={triggerClass}
          {...aria}
        >
          <BaseSelect.Value className="select-value" placeholder={placeholder} />
          <BaseSelect.Icon aria-hidden="true">
            <ChevronDown size={15} />
          </BaseSelect.Icon>
        </BaseSelect.Trigger>
        <BaseSelect.Positioner
          ref={positioner}
          popover="manual"
          positionMethod="fixed"
          sideOffset={6}
          collisionPadding={8}
          align="start"
          alignItemWithTrigger={false}
          className="select-positioner"
        >
          <BaseSelect.Popup className="select-popup" finalFocus={trigger}>
            <BaseSelect.List aria-labelledby={labelId}>
              {options.map((opt) => (
                <BaseSelect.Item key={opt.value} value={opt.value} className="select-option">
                  <BaseSelect.ItemText>{opt.label}</BaseSelect.ItemText>
                  <BaseSelect.ItemIndicator aria-hidden="true">
                    <Check size={14} />
                  </BaseSelect.ItemIndicator>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Root>
    </div>
  );
}

export function FieldGroup({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="section-group" aria-labelledby={id}>
      <h2 id={id} className="group-label">
        {label}
      </h2>
      {children}
    </section>
  );
}
