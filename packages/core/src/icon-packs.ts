export const DOODL_DRAWING = 'tech.waow.doodl.drawing';
export const DOODL_ICON_PACK = 'tech.waow.doodl.iconpack';
/** asked for only when someone publishes an icon pack: save the drawings and the pack to their account. */
export const ICON_PACK_SCOPE_PARTS = [`repo:${DOODL_DRAWING}?action=create`, `repo:${DOODL_ICON_PACK}?action=create&action=update&action=delete`] as const;
