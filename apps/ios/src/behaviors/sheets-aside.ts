type OpenSheet = { hide(): Promise<void>; show(): void };

/** The sheets on screen, so something that opens over the app can have them gone first and back after. */
export function createSheetsAside() {
  const open = new Set<OpenSheet>();
  return {
    add(sheet: OpenSheet) {
      open.add(sheet);
      return () => { open.delete(sheet); };
    },
    /** settles once iOS has taken every open sheet down; the answer puts back the ones still wanted */
    async hide() {
      const hidden = [...open];
      await Promise.all(hidden.map(sheet => sheet.hide()));
      return () => { for (const sheet of hidden) if (open.has(sheet)) sheet.show(); };
    },
  };
}

export const sheetsAside = createSheetsAside();
