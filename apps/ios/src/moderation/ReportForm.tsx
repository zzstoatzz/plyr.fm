import { sayFailure } from '@plyr/next-core/plain-error';
import { useState } from 'react';
import { View } from 'react-native';
import { noteTooLong, REPORT_REASONS, type ReportReason } from '@plyr/next-core/moderation';
import { Choice } from '../AccountPieces';
import { authorizeReports, signInCancelled, useAuth } from '../auth';
import { Action, Copy, Field } from '../controls';
import { toast } from '../toast';
import { moderation } from './client';

export type ReportKind = 'track' | 'comment' | 'artist' | 'pack';

export function reportTitle(kind: ReportKind, name: string) {
  return kind === 'comment' ? `report ${name}'s comment` : kind === 'artist' ? `report ${name}` : `report "${name}"`;
}

/** what's wrong and an optional note, sent to plyr.fm's moderators; `owner` never learns who sent it */
export function ReportForm({ subject, kind, name, owner, done }: { subject: string; kind: ReportKind; name: string; owner?: string; done: () => void }) {
  const auth = useAuth();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // the sensitive audio setting only hides tracks
  const reasons = kind === 'track' ? REPORT_REASONS : REPORT_REASONS.filter(option => option.value !== 'sexual');
  const tooLong = noteTooLong(detail);

  async function allow() {
    setBusy(true);
    setError('');
    // this sheet starts afresh after stepping aside for the account host's page, so what went wrong can't be said in it
    try { await authorizeReports(); } catch (failure) { if (!signInCancelled(failure)) toast.error(sayFailure(failure, 'couldn’t ask your account host. try again.')); }
    finally { setBusy(false); }
  }

  async function send() {
    if (busy || !reason || tooLong || !auth.agent) return;
    setBusy(true);
    setError('');
    try {
      await moderation(auth.agent).report(subject, reason, detail);
      toast.success(kind === 'track' ? `thanks. we'll take a look at "${name}".` : "thanks. we'll take a look.", 5000);
      done();
    } catch (failure) {
      // keep what they picked and wrote, so trying again is one tap
      setError(sayFailure(failure, "that didn't go through. try again."));
      setBusy(false);
    }
  }

  if (!auth.reporting) return <View style={{ gap: 12 }}>
    <Copy>to send reports, let plyr.fm send them for you. you'll come right back here.</Copy>
    <Action primary label={busy ? 'opening…' : 'allow reports'} disabled={busy} onPress={() => void allow()} />
    {error ? <Copy live>{error}</Copy> : null}
  </View>;

  return <View style={{ gap: 10 }}>
    <Copy>tell us what's wrong. a person reads every report.</Copy>
    {reasons.map(option => <Choice key={option.value} label={option.detail ? `${option.label} · ${option.detail}` : option.label}
      selected={reason === option.value} onPress={() => setReason(option.value)} />)}
    {reason ? <Field label="anything that helps (optional)" value={detail} onChangeText={setDetail} multiline editable={!busy} /> : null}
    {tooLong ? <Copy live>that note is too long. shorten it a little.</Copy> : null}
    {error ? <Copy live>{error}</Copy> : null}
    {owner ? <Copy>{owner} won't see who reported</Copy> : null}
    <Action primary label={busy ? 'sending…' : 'send report'} disabled={!reason || busy || tooLong} onPress={() => void send()} />
  </View>;
}
