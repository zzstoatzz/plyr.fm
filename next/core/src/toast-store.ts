export type ToastType = 'success' | 'info' | 'warning' | 'error';
export interface Toast<Action> { id: number; message: string; type: ToastType; action?: Action; key?: string; leaving: boolean }

/** How long each kind stays by default. 0 keeps a toast until it is dismissed or updated to a duration. */
export const TOAST_DURATION: Record<ToastType, number> = { success: 3000, info: 3000, warning: 4000, error: 5000 };
const LIMIT = 3;

/** House style: lowercase sentences, no trailing period. Error copy from core ends in one, so it comes off here. */
const tidy = (message: string) => message.trim().replace(/(?<!\.)\.$/, '');

/**
 * The one toast model for web and iOS: newest first, at most three, a `key` replaces the live toast with that key,
 * `update` changes a toast in place (one toast per flow), and a leaving toast stays `leaveMs` so it can animate out.
 */
export function toastStore<Action>(leaveMs: number) {
  let toasts: Toast<Action>[] = [];
  let serial = 0;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  const publish = (next: Toast<Action>[]) => { toasts = next; for (const listener of listeners) listener(); };

  function expire(id: number, duration: number) {
    clearTimeout(timers.get(id));
    timers.delete(id);
    if (duration > 0) timers.set(id, setTimeout(() => dismiss(id), duration));
  }

  function add(message: string, type: ToastType = 'info', duration = TOAST_DURATION[type], action?: Action, key?: string) {
    const same = key === undefined ? undefined : toasts.find(item => item.key === key && !item.leaving);
    if (same) {
      publish(toasts.map(item => item === same ? { ...item, message: tidy(message), type, action } : item));
      expire(same.id, duration);
      return same.id;
    }
    const id = ++serial;
    publish([{ id, message: tidy(message), type, action, key, leaving: false }, ...toasts]);
    for (const extra of toasts.filter(item => !item.leaving).slice(LIMIT)) dismiss(extra.id);
    expire(id, duration);
    return id;
  }

  function dismiss(id: number) {
    if (!toasts.some(item => item.id === id && !item.leaving)) return;
    clearTimeout(timers.get(id));
    timers.delete(id);
    if (leaveMs <= 0) { publish(toasts.filter(item => item.id !== id)); return; }
    publish(toasts.map(item => item.id === id ? { ...item, leaving: true } : item));
    setTimeout(() => publish(toasts.filter(item => item.id !== id)), leaveMs);
  }

  /** Changes a live toast in place; a `duration` restarts its timer (pass one when a progress toast reaches its end). */
  function update(id: number, message: string, type?: ToastType, duration?: number) {
    if (!toasts.some(item => item.id === id && !item.leaving)) return;
    publish(toasts.map(item => item.id === id ? { ...item, message: tidy(message), type: type ?? item.type } : item));
    if (duration !== undefined) expire(id, duration);
  }

  return {
    add, dismiss, update, leave: leaveMs,
    dismissKey(key: string) { for (const item of toasts.filter(item => item.key === key)) dismiss(item.id); },
    success: (message: string, duration = TOAST_DURATION.success, action?: Action) => add(message, 'success', duration, action),
    info: (message: string, duration = TOAST_DURATION.info, action?: Action) => add(message, 'info', duration, action),
    warning: (message: string, duration = TOAST_DURATION.warning, action?: Action) => add(message, 'warning', duration, action),
    error: (message: string, duration = TOAST_DURATION.error, action?: Action) => add(message, 'error', duration, action),
    snapshot: () => toasts,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
