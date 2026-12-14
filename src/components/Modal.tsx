import { useEffect, useRef, useState, type ReactNode } from 'react';
import { contextMenu } from '../core/contextMenu';
import { store, useApp } from '../core/store';

export function Modal({ title, onClose, children, footer, width }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" style={width ? { width } : undefined} onMouseDown={e => e.stopPropagation()}>
        <div className="modal-head"><span>{title}</span><button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ContextMenuHost() {
  const state = contextMenu.useStore();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: state.x, y: state.y });
  useEffect(() => {
    if (!state.open) return;
    const el = ref.current;
    let x = state.x, y = state.y;
    if (el) {
      const r = el.getBoundingClientRect();
      x = Math.min(x, window.innerWidth - r.width - 8);
      y = Math.min(y, window.innerHeight - r.height - 8);
    }
    setPos({ x, y });
    const close = () => contextMenu.getState().close();
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [state.open, state.x, state.y]);
  if (!state.open) return null;
  return (
    <div ref={ref} className="ctx-menu" style={{ left: pos.x, top: pos.y }} onMouseDown={e => e.stopPropagation()}>
      {state.items.map((item, i) => {
        if (item.separator) return <div key={i} className="ctx-sep" />;
        if (item.section && !item.label) return <div key={i} className="ctx-label">{item.section}</div>;
        return (
          <div
            key={i}
            className={`ctx-item${item.danger ? ' danger' : ''}${item.disabled ? ' disabled' : ''}`}
            onClick={() => { if (item.disabled) return; item.onClick?.(); contextMenu.getState().close(); }}
            style={item.disabled ? { opacity: 0.4, cursor: 'default' } : undefined}
          >
            <span>{item.label}</span>
            {item.shortcut && <span className="shortcut">{item.shortcut}</span>}
          </div>
        );
      })}
    </div>
  );
}

export function ToastHost() {
  const state = useApp();
  return (
    <div className="toasts">
      {state.toasts.map(t => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => store.dismissToast(t.id)}>{t.text}</div>
      ))}
    </div>
  );
}
