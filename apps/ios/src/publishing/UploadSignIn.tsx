import { SignInPrompt } from '../controls';
import { usePendingSharedAudio } from './shared-audio';

export function UploadSignIn({ onlyYou }: { onlyYou: boolean }) {
  return <SignInPrompt to={onlyYou ? '/upload?visibility=only-you' : '/upload'}>sign in to upload {usePendingSharedAudio() || 'a track'}.</SignInPrompt>;
}
