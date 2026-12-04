/**
 * `addEventListener` that hands back its own removal, for listeners that live only while some
 * condition holds: return it from a `createEffect` apply phase or an `onSettled` callback.
 * (`makeEventListener` registers an `onCleanup`, which Solid 2 allows only in the component
 * body or a computation, not in those callbacks.)
 */
export function addListener<E extends Event = Event>(
  target: EventTarget,
  type: string,
  handler: (ev: E) => void,
  options?: AddEventListenerOptions,
): () => void {
  const fn = handler as EventListener;
  target.addEventListener(type, fn, options);
  return () => target.removeEventListener(type, fn, options);
}
