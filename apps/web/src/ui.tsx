import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { renderSVG } from "uqr";
import { Icon, type IconName } from "./icons.tsx";
import { parseNumber } from "./lib/format.ts";

export { Icon, type IconName };

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "main" | "plain" | "quiet" | "danger"; big?: boolean; icon?: IconName };

export function Button({ kind = "plain", big, icon, className = "", type = "button", children, ...rest }: ButtonProps) {
  return (
    <button type={type} className={`btn btn-${kind} ${big ? "btn-big" : ""} ${className}`} {...rest}>
      {icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  );
}

/** A button that is only a picture, so it always needs words for a screen reader. */
export function IconButton({ icon, label, small, className = "", ...rest }: { icon: IconName; label: string; small?: boolean } & Omit<ButtonProps, "children" | "big" | "icon">) {
  return (
    <Button kind="quiet" aria-label={label} title={label} className={`btn-icon ${small ? "btn-small" : ""} ${className}`} {...rest}>
      <Icon name={icon} />
    </Button>
  );
}

/** Things people need now and then, behind one button. Shut again by choosing, clicking elsewhere or Escape. */
export function Menu({ label = "More", icon = "more", className = "btn", current, children }: { label?: ReactNode; icon?: IconName; className?: string; current?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const close = () => ref.current && (ref.current.open = false);
  useEffect(() => {
    const away = (e: Event) => ref.current?.contains(e.target as Node) || close();
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, []);
  return (
    <details
      ref={ref}
      className="menu"
      onClick={(e) => (e.target as Element).closest(".menu-list a, .menu-list button") && close()}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !ref.current?.open) return;
        close();
        ref.current.querySelector("summary")!.focus();
      }}
    >
      <summary className={className} aria-current={current ? "page" : undefined}>
        <Icon name={icon} />
        <span>{label}</span>
        <Icon name="open" />
      </summary>
      <div className="menu-list">{children}</div>
    </details>
  );
}

/**
 * A part of a page that says in one line how things are, and shows the rest when asked. `open` is for
 * when it needs attention: it opens by itself, but a person who closes it is left in peace.
 */
export function Fold({ icon, title, status, tone, open = false, children }: { icon: IconName; title: string; status?: ReactNode; tone?: "good" | "warn" | "bad"; open?: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) setShown(true);
  }, [open]);
  return (
    <details className={`panel fold ${tone ? `fold-${tone}` : ""}`} open={shown} onToggle={(e) => e.target === e.currentTarget && setShown(e.currentTarget.open)}>
      <summary>
        <Icon name={icon} />
        <h2>{title}</h2>
        {status ? <span className="fold-status">{status}</span> : null}
        <Icon name="open" />
      </summary>
      <div className="fold-body stack">{children}</div>
    </details>
  );
}

/** Settings most people leave alone. Opens by itself when one of them is in use. */
export function MoreOptions({ label = "More options", used = false, children }: { label?: string; used?: boolean; children: ReactNode }) {
  const [start] = useState(used);
  return (
    <details className="more-options" open={start}>
      <summary>
        <Icon name="sliders" />
        {label}
        <Icon name="open" />
      </summary>
      <div className="stack">{children}</div>
    </details>
  );
}

/** The top of every page: where you came from, what this is, and what you can do with it. */
export function PageHead({ title, children, back, actions, sticky }: { title: ReactNode; children?: ReactNode; back?: ReactNode; actions?: ReactNode; sticky?: boolean }) {
  return (
    <header className={`page-head ${sticky ? "page-head-sticky" : ""}`}>
      <div className="page-head-text">
        {back}
        <h1>{title}</h1>
        {children ? <p>{children}</p> : null}
      </div>
      {actions ? <div className="row">{actions}</div> : null}
    </header>
  );
}

/** Part of a `.sections` panel: heading on the left, contents on the right. `wide` puts them below each other. */
export function Section({ title, hint, children, wide, actions }: { title: string; hint?: ReactNode; children: ReactNode; wide?: boolean; actions?: ReactNode }) {
  return (
    <section className={`section ${wide ? "section-wide" : ""}`}>
      <div className={`section-head ${actions ? "row between" : ""}`}>
        <div>
          <h2>{title}</h2>
          {hint ? <p>{hint}</p> : null}
        </div>
        {actions}
      </div>
      <div className="section-body">{children}</div>
    </section>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input className="input" {...p} />;
export const Textarea = (p: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea className="input" {...p} />;
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select className="input" {...p} />;

/** Text box for a number. Keeps what was typed until it makes sense as one. */
export function NumberInput({
  value,
  onChange,
  empty = null,
  ...rest
}: { value: number | null | undefined; onChange: (v: number | null) => void; empty?: number | null } & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const [text, setText] = useState(value == null ? "" : String(value));
  const typed = text.trim() === "" ? empty : parseNumber(text);
  useEffect(() => {
    if (typed !== (value ?? empty)) setText(value == null ? "" : String(value));
    // Only follow changes from outside; `typed` changing means the person is typing.
  }, [value]);
  return (
    <input
      className={`input input-number ${text.trim() !== "" && parseNumber(text) === null ? "input-bad" : ""}`}
      inputMode="decimal"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const v = e.target.value.trim() === "" ? empty : parseNumber(e.target.value);
        if (v !== null || e.target.value.trim() === "") onChange(v);
      }}
      {...rest}
    />
  );
}

export function Check({ label, hint, checked, onChange, disabled }: { label: ReactNode; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {hint ? <span className="field-hint">{hint}</span> : null}
      </span>
    </label>
  );
}

/** Team numbers look like the boards on the rafts: black on white. */
export function TeamNumber({ n, size = "" }: { n: string; size?: "big" | "" }) {
  return <span className={`board ${size ? `board-${size}` : ""}`}>{n || "–"}</span>;
}

export function Dialog({ title, onClose, children, actions, wide }: { title: string; onClose: () => void; children: ReactNode; actions?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dialog ${wide ? "dialog-wide" : ""}`}
      aria-labelledby={id}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
    >
      <header className="dialog-head">
        <h2 id={id}>{title}</h2>
        <IconButton icon="close" label="Close" onClick={onClose} />
      </header>
      <div className="dialog-body">{children}</div>
      {actions ? <footer className="dialog-foot">{actions}</footer> : null}
    </dialog>
  );
}

export function Confirm({ title, children, action, danger, busy, error, onConfirm, onClose }: { title: string; children: ReactNode; action: string; danger?: boolean; busy?: boolean; error?: string | null; onConfirm: () => void; onClose: () => void }) {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind={danger ? "danger" : "main"} disabled={busy} onClick={onConfirm}>
            {action}
          </Button>
        </>
      }
    >
      {children}
      <Problem>{error}</Problem>
    </Dialog>
  );
}

export function Notice({ kind = "info", children, action }: { kind?: "info" | "good" | "warn" | "bad"; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`notice notice-${kind}`} role={kind === "bad" ? "alert" : undefined}>
      <Icon name={kind} />
      <div>{children}</div>
      {action}
    </div>
  );
}

export const Problem = ({ children }: { children: ReactNode }) => (children ? <Notice kind="bad">{children}</Notice> : null);

export function Empty({ title, icon, children }: { title: string; icon?: IconName; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon ? <Icon name={icon} /> : null}
      <strong>{title}</strong>
      {children ? <div>{children}</div> : null}
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: [T, ReactNode][]; label: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" role="tab" aria-selected={v === value} className="tab" onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function Qr({ text, size = 200 }: { text: string; size?: number }) {
  return <div className="qr" style={{ width: size, height: size }} role="img" aria-label="QR code" dangerouslySetInnerHTML={{ __html: renderSVG(text, { border: 2 }) }} />;
}

export function PickFile({ label, accept, onFile, kind, disabled, icon = "file" }: { icon?: IconName; label: string; accept: string; onFile: (f: File) => void; kind?: ButtonProps["kind"]; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button kind={kind} icon={icon} disabled={disabled} onClick={() => ref.current?.click()}>
        {label}
      </Button>
      <input
        ref={ref}
        type="file"
        accept={accept}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onFile(f);
        }}
      />
    </>
  );
}
