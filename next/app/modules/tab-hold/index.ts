import { requireOptionalNativeModule } from 'expo';

type TabHold = {
  attach(): Promise<boolean>;
  addListener(event: 'onHold', listener: (event: { index: number; count: number }) => void): { remove(): void };
};

const native = requireOptionalNativeModule<TabHold>('TabHold');

/** calls `onHold` when the last native tab bar item is held; a no-op in builds without the module */
export function onLastTabHold(onHold: () => void): () => void {
  if (!native) return () => {};
  const subscription = native.addListener('onHold', ({ index, count }) => { if (index === count - 1) onHold(); });
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // the bar mounts after the first render, so keep looking for a few seconds
  const attach = () => void native.attach().catch(() => false).then(found => {
    if (!found && ++tries < 20) timer = setTimeout(attach, 250);
  });
  attach();
  return () => { clearTimeout(timer); subscription.remove(); };
}
