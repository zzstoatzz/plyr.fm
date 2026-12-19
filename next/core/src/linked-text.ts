export type TextPart = { text: string; href?: string };

const url = String.raw`https?:\/\/(?:[^\s()<>\[\]]|\([^\s()<>]*\))+`;
const pattern = new RegExp(String.raw`\[([^\]\n]+)\]\((${url})\)|(${url})`, 'gi');
const trailing = /[.,;:!?'"’”*_]+$/;

function web(href: string) {
  try {
    const parsed = new URL(href);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/** Words someone wrote, split into plain runs and links: markdown `[label](https://…)` and bare http(s) addresses.
 *  Only http and https become links; anything else stays as written. */
export function linkParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  const push = (part: TextPart) => {
    const last = parts.at(-1);
    if (!part.href && last && !last.href) last.text += part.text;
    else if (part.text) parts.push(part);
  };
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    const [whole, label, labelled, bare] = match;
    let raw = whole;
    let part: TextPart | undefined;
    if (labelled) {
      const href = web(labelled);
      if (href) part = { text: label, href };
    } else {
      raw = bare.replace(trailing, '');
      const href = web(raw);
      if (href) part = { text: raw, href };
    }
    push({ text: text.slice(at, match.index) });
    push(part ?? { text: raw });
    at = match.index + raw.length;
  }
  push({ text: text.slice(at) });
  return parts;
}

export function hasLinks(parts: TextPart[]) {
  return parts.some(part => part.href);
}
