type Routes = Readonly<{ key: string; routes: readonly Readonly<{ key: string }>[] }>;

/** the action that takes one page out of its own tab's stack, wherever it sits there; nothing when it's gone already or is the tab's first page */
export function takeOut(stack: Routes | undefined, page: string) {
  if (!stack || stack.routes.findIndex(route => route.key === page) < 1) return undefined;
  return { type: 'POP', payload: { count: 1 }, source: page, target: stack.key } as const;
}
