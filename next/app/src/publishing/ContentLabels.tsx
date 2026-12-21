import { SwitchRow } from './UploadPieces';

/** the explicit badge and the sexual-content label, the same two switches on upload and edit */
export function ContentLabels({ explicit, sexual, onExplicit, onSexual, disabled }: {
  explicit: boolean; sexual: boolean; onExplicit: (value: boolean) => void; onSexual: (value: boolean) => void; disabled?: boolean;
}) {
  return <>
    <SwitchRow label="explicit" detail="strong language, violence, sex or drug references. shows an E next to the title." value={explicit} onChange={onExplicit} disabled={disabled} />
    <SwitchRow label="sexual content" detail="kept off home, tags and search. it still plays from its link and your profile." value={sexual} onChange={onSexual} disabled={disabled} />
  </>;
}
