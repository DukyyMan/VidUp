/** Tiny event bus for "open an inspector panel / show a toast" style cross-component needs. */
type Handler<T = unknown> = (payload: T) => void;
class MiniBus {
  private handlers = new Map<string, Set<Handler<never>>>();
  on<T>(event: string, fn: Handler<T>): () => void {
    let set = this.handlers.get(event);
    if (!set) { set = new Set(); this.handlers.set(event, set); }
    set.add(fn as Handler<never>);
    return () => { set!.delete(fn as Handler<never>); };
  }
  emit<T>(event: string, payload: T) {
    this.handlers.get(event)?.forEach(fn => { (fn as Handler<T>)(payload); });
  }
}
export const bus = new MiniBus();
