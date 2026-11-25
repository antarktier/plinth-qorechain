import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import { useLayoutEffect, useRef, useState, type AriaAttributes, type ReactNode } from "react";

type Option<Value> = { value: Value; label: ReactNode };

export function Select<Value extends string | number>({
  id,
  label,
  labelHidden,
  className,
  value,
  onValueChange,
  options,
  disabled,
  placeholder,
  ...aria
}: {
  id: string;
  label: string;
  labelHidden?: boolean;
  className?: string;
  value: Value | null;
  onValueChange(this: void, value: NoInfer<Value>): void;
  options: readonly Option<Value>[];
  disabled?: boolean;
  placeholder?: string;
} & Pick<AriaAttributes, "aria-invalid" | "aria-describedby">) {
  const labelId = `${id}-label`;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const positioner = useRef<HTMLDivElement>(null);

  // The top layer clears pane clipping and keeps the listbox in the field's tab order.
  useLayoutEffect(() => {
    const element = positioner.current;
    if (open) element?.showPopover?.();
    else element?.hidePopover?.();
  }, [open]);

  return (
    <div className={className ? `field ${className}` : "field"}>
      <label htmlFor={id} id={labelId} className={labelHidden ? "sr-only" : undefined}>
        {label}
      </label>
      <BaseSelect.Root
        value={value}
        onValueChange={(next) => {
          if (next !== null) onValueChange(next);
        }}
        items={options}
        disabled={disabled}
        open={open}
        onOpenChange={setOpen}
        modal={false}
      >
        <BaseSelect.Trigger
          ref={trigger}
          id={id}
          className="select-trigger"
          aria-labelledby={labelId}
          {...aria}
        >
          <BaseSelect.Value className="select-value" placeholder={placeholder} />
          <ChevronDown size={16} aria-hidden="true" />
        </BaseSelect.Trigger>
        <BaseSelect.Positioner
          ref={positioner}
          popover="manual"
          positionMethod="fixed"
          className="select-positioner"
          align="start"
          alignItemWithTrigger={false}
          sideOffset={4}
          collisionPadding={8}
        >
          <BaseSelect.Popup className="select-popup" aria-labelledby={labelId} finalFocus={trigger}>
            {options.map((option) => (
              <BaseSelect.Item className="select-option" key={option.value} value={option.value}>
                <BaseSelect.ItemText>{option.label}</BaseSelect.ItemText>
                <BaseSelect.ItemIndicator>
                  <Check size={16} aria-hidden="true" />
                </BaseSelect.ItemIndicator>
              </BaseSelect.Item>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Root>
    </div>
  );
}
