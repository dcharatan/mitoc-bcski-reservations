import { STATUS_LABEL, type RequestStatus } from "@bcski/shared";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export function Notice({ kind = "info", children }: { kind?: "info" | "warning" | "error"; children: ReactNode }) {
  return (
    <div className={`notice ${kind}`} role={kind === "error" ? "alert" : undefined}>
      {children}
    </div>
  );
}

export const ErrorNotice = ({ error }: { error: Error | null }) =>
  error && <Notice kind="error">{error.message}</Notice>;

export const StatusBadge = ({ status }: { status: RequestStatus }) => (
  <span className={`badge ${status}`}>{STATUS_LABEL[status]}</span>
);

/** A "?" that explains something. Works by hover, keyboard and touch. */
export function Help({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span
      className="help"
      onPointerEnter={(e) => e.pointerType === "mouse" && setOpen(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && setOpen(false)}
    >
      <button
        type="button"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
      >
        ?
      </button>
      {open && (
        <span role="tooltip" id={id}>
          {children}
        </span>
      )}
    </span>
  );
}

interface FieldProps {
  name: string;
  label: ReactNode;
  /** Shown above the control: something to read before answering. */
  prompt?: ReactNode;
  /** Shown below the control, until there's an error to show instead. */
  hint?: ReactNode;
  error?: string | undefined;
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby": string }) => ReactNode;
}

/** A labelled control. `data-field` lets the form jump to the first problem. */
export function Field({ name, label, prompt, hint, error, children }: FieldProps) {
  const id = useId();
  return (
    <div className="field" data-field={name}>
      <label htmlFor={id}>{label}</label>
      {prompt && (
        <p id={`${id}-prompt`} className="prompt">
          {prompt}
        </p>
      )}
      {children({ id, "aria-invalid": !!error, "aria-describedby": `${id}-prompt ${id}-note` })}
      <p id={`${id}-note`} className={error ? "note error" : "note"}>
        {error ?? hint}
      </p>
    </div>
  );
}

interface ChoiceProps<T extends string> {
  name: string;
  label: ReactNode;
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
  error?: string | undefined;
  inline?: boolean;
}

export function Choice<T extends string>({ name, label, options, value, onChange, error, inline }: ChoiceProps<T>) {
  const id = useId();
  return (
    <fieldset className="field" data-field={name} aria-describedby={error ? id : undefined}>
      <legend>{label}</legend>
      <div className={inline ? "options inline" : "options"}>
        {options.map((option) => (
          <label key={option.value} className="option">
            <input
              type="radio"
              name={`${id}-${name}`}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
      {error && (
        <p id={id} className="note error">
          {error}
        </p>
      )}
    </fieldset>
  );
}

export function Check({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="option">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  );
}

export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busy: boolean;
  error: Error | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title}>
      <h2>{title}</h2>
      {children}
      <ErrorNotice error={error} />
      <div className="actions end">
        <button type="button" onClick={onClose}>
          Keep it
        </button>
        <button type="button" className="danger" disabled={busy} onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

/** One row of a `<dl className="facts">`. Short ones go side by side if there's room. */
export const Fact = ({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) => (
  <div className={wide ? "wide" : undefined}>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);

export const Loading = () => <p className="muted">Loading…</p>;
