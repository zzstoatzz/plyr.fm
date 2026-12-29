type OpenSheet = { hide(): Promise<void>; show(): void };
/** a sheet fades out in about 0.3 s, and once it is unmounted iOS can't tell us it's done */
const LEAVES_MS = 500;
/** iOS says when a sheet is down; if it ever doesn't, nothing waits for it longer than this */
const AT_MOST_MS = 2_000;
const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/** The sheets on screen, so something that opens over the app can have them gone first and back after. */
export function createSheetsAside() {
  const open = new Set<OpenSheet>();
  const leaving = new Set<Promise<void>>();
  return {
    /** whether a sheet is up, or still on its way down */
    get any() { return open.size > 0 || leaving.size > 0; },
    /** the answer takes the sheet off the list; `going` when iOS is still putting it away */
    add(sheet: OpenSheet) {
      open.add(sheet);
      return (going = false) => {
        if (!open.delete(sheet) || !going) return;
        const gone = wait(LEAVES_MS).then(() => { leaving.delete(gone); });
        leaving.add(gone);
      };
    },
    /** settles once iOS has taken every open sheet down; the answer puts back the ones still wanted */
    async hide() {
      const hidden = [...open];
      await Promise.all([...leaving, ...hidden.map(sheet => Promise.race([sheet.hide(), wait(AT_MOST_MS)]))]);
      return () => { for (const sheet of hidden) if (open.has(sheet)) sheet.show(); };
    },
  };
}

export const sheetsAside = createSheetsAside();
