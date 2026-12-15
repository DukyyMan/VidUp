/** Global context menu system — one host rendered at app root. */
import { create } from './tinyStore';

export interface CtxItem {
  label?: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  section?: string;
  onClick?: () => void;
}
interface CtxState {
  open: boolean;
  x: number;
  y: number;
  items: CtxItem[];
  show(x: number, y: number, items: CtxItem[]): void;
  close(): void;
}
export const contextMenu = create<CtxState>((set) => ({
  open: false, x: 0, y: 0, items: [],
  show: (x, y, items) => set({ open: true, x, y, items }),
  close: () => set({ open: false }),
}));

export function openContextMenu(e: React.MouseEvent | MouseEvent, items: CtxItem[]) {
  e.preventDefault();
  e.stopPropagation();
  const evt = 'nativeEvent' in e ? (e.nativeEvent as MouseEvent) : e as MouseEvent;
  contextMenu.getState().show(evt.clientX, evt.clientY, items);
}
