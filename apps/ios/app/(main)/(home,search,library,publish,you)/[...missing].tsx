import { Copy, InlineLink, Page } from '../../../src/controls';

/** Any address no other screen claims, inside the tabs so the player stays up. */
export default function Missing() {
  return <Page title="not found">
    <Copy>there&apos;s nothing at this address.</Copy>
    <InlineLink standalone href="/">go home</InlineLink>
  </Page>;
}
